import { describe, expect, it } from 'vitest';
import { ADDONS, calculateExtendedSupportFees } from '../app-v2/data/eks-data';
import { routeDeprecationRules } from '../data/deprecations';
import { planningDefaults } from '../data/planning';
import type { EksVersion } from '../data/versions';
import { addonFleetReadiness, addonReadiness } from './addon-readiness';
import { setAddonNotUsed, updateAddonChecklistEntry, type AddonChecklistState } from './addon-state';
import { DEFAULT_EXECUTION_STATE, updateExecutionStep } from './execution-state';
import { fleetToCsv, parseFleetImport } from './fleet-tools';
import { ALL_EKS_VERSIONS } from './planner-state';
import { buildExternalScannerEvidence, buildScannerEvidence, scanManifest } from './scanner-state';

const TARGET = ALL_EKS_VERSIONS[ALL_EKS_VERSIONS.length - 1];

function validateAll(state: AddonChecklistState = {}) {
  return ADDONS.reduce(
    (next, addon) => updateAddonChecklistEntry(next, addon.id, addon.validationChecklist.map((_, index) => index), TARGET, '2026-12-05'),
    state,
  );
}

describe('add-on readiness comes only from user evidence', () => {
  it('starts every add-on as not checked instead of a built-in pass or failure', () => {
    const fleet = addonFleetReadiness(ADDONS, {}, TARGET);
    expect(fleet.status).toBe('queued');
    expect(fleet.validated).toBe(0);
    expect(fleet.rows.every(row => row.status === 'queued' && row.label === 'Not checked')).toBe(true);
  });

  it('passes once every add-on in use is validated for the target', () => {
    const fleet = addonFleetReadiness(ADDONS, validateAll(), TARGET);
    expect(fleet.complete).toBe(true);
    expect(fleet.status).toBe('passed');
  });

  it('lets a team mark an add-on as not in use', () => {
    const [first, ...rest] = ADDONS;
    let state = setAddonNotUsed({}, first.id, true);
    state = rest.reduce(
      (next, addon) => updateAddonChecklistEntry(next, addon.id, addon.validationChecklist.map((_, index) => index), TARGET, '2026-12-05'),
      state,
    );
    const fleet = addonFleetReadiness(ADDONS, state, TARGET);
    expect(addonReadiness(first, state, TARGET).label).toBe('Not in use');
    expect(fleet.notUsed).toBe(1);
    expect(fleet.complete).toBe(true);
    expect(addonFleetReadiness(ADDONS, setAddonNotUsed(state, first.id, false), TARGET).complete).toBe(false);
  });

  it('flags evidence captured for another target as stale', () => {
    const state = updateAddonChecklistEntry({}, ADDONS[0].id, [0, 1, 2, 3], '1.30', '2026-12-05');
    expect(addonReadiness(ADDONS[0], state, TARGET).status).toBe('warning');
    expect(addonReadiness(ADDONS[0], state, TARGET).stale).toBe(true);
  });
});

describe('manifest scanner shapes', () => {
  it('finds a removed API when kind comes before apiVersion', () => {
    expect(scanManifest('kind: PodSecurityPolicy\napiVersion: policy/v1beta1\nmetadata:\n  name: x\n')).toHaveLength(1);
  });

  it('finds removed APIs in kubectl list output', () => {
    const list = 'apiVersion: v1\nkind: List\nitems:\n- apiVersion: policy/v1beta1\n  kind: PodSecurityPolicy\n  metadata:\n    name: a\n- kind: CronJob\n  apiVersion: batch/v1beta1\n  metadata:\n    name: b\n';
    expect(scanManifest(list).map(finding => finding.kind)).toEqual(['PodSecurityPolicy', 'CronJob']);
  });

  it('finds removed APIs in JSON, single line or pretty printed', () => {
    expect(scanManifest('{"apiVersion": "policy/v1beta1", "kind": "PodSecurityPolicy"}')).toHaveLength(1);
    expect(scanManifest('{\n  "kind": "Ingress",\n  "apiVersion": "extensions/v1beta1",\n  "metadata": {}\n}')).toHaveLength(1);
  });

  it('does not pair a resource with the kind of a nested reference', () => {
    const hpa = 'apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nspec:\n  scaleTargetRef:\n    apiVersion: extensions/v1beta1\n    kind: Deployment\n';
    expect(scanManifest(hpa).map(finding => `${finding.apiVersion} ${finding.kind}`)).toEqual(['extensions/v1beta1 Deployment']);
    const clean = 'apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nspec:\n  scaleTargetRef:\n    apiVersion: apps/v1\n    kind: Deployment\n';
    expect(scanManifest(clean)).toHaveLength(0);
  });

  it('covers the common removals from 1.16, 1.22 and 1.25', () => {
    expect(scanManifest('apiVersion: apps/v1beta1\nkind: Deployment\n')).toHaveLength(1);
    expect(scanManifest('apiVersion: apiextensions.k8s.io/v1beta1\nkind: CustomResourceDefinition\n')).toHaveLength(1);
    expect(scanManifest('apiVersion: autoscaling/v2beta1\nkind: HorizontalPodAutoscaler\n')).toHaveLength(1);
  });

  it('refuses to call text without any Kubernetes resource a clean scan', () => {
    expect(buildScannerEvidence('just some notes\nnothing to see').status).toBe('scan_error');
    expect(buildScannerEvidence('apiVersion: apps/v1\nkind: Deployment\n').status).toBe('clean');
  });
});

describe('external scanner import', () => {
  it('does not record a clean scan for unrecognized text', () => {
    const result = buildExternalScannerEvidence('hello this is not scanner output');
    expect(result.evidence.status).toBe('scan_error');
    expect(result.warnings[0]).toMatch(/not recognized/);
  });

  it('accepts a scanner report that states there are no findings', () => {
    expect(buildExternalScannerEvidence('There were no resources found with known deprecated apiVersions.').evidence.status).toBe('clean');
  });
});

describe('fleet import and export', () => {
  it('clamps versions outside the dataset and says so, instead of using a sample default', () => {
    const oldest = ALL_EKS_VERSIONS[0];
    const result = parseFleetImport('[{"name":"legacy","version":"1.20"},{"name":"future","version":"1.99"},{"name":"nameless"}]');
    expect(result.rows[0].from).toBe(oldest);
    expect(result.rows[1].from).toBe(TARGET);
    expect(result.warnings[0]).toMatch(/EKS 1\.20 is older than the tracked data/);
    expect(result.warnings[1]).toMatch(/EKS 1\.99 is newer than the tracked data/);
    expect(result.warnings[2]).toMatch(/no source version found/);
  });

  it('does not warn when a patch or v-prefixed version resolves cleanly', () => {
    const result = parseFleetImport(`[{"name":"a","version":"v${TARGET}.3"}]`);
    expect(result.rows[0].from).toBe(TARGET);
    expect(result.warnings).toEqual([]);
  });

  it('round-trips names with commas and quotes through CSV', () => {
    const csv = fleetToCsv([{ id: '1', name: 'prod, "east"', from: TARGET, to: TARGET, clusters: 2 }]);
    expect(csv.split('\n')[1]).toBe('"prod, ' + '""east""' + '"' + `,${TARGET},${TARGET},2`);
    expect(parseFleetImport(csv).rows[0]).toMatchObject({ name: 'prod, "east"', from: TARGET, clusters: 2 });
  });
});

describe('execution history', () => {
  it('keeps one entry for a typed note and a new entry for each status change', () => {
    let state = DEFAULT_EXECUTION_STATE;
    for (const notes of ['h', 'he', 'hel', 'hello']) {
      state = updateExecutionStep(state, 'preflight', { notes });
    }
    expect(state.history).toHaveLength(1);
    expect(state.history[0].notes).toBe('hello');
    state = updateExecutionStep(state, 'preflight', { status: 'running' });
    state = updateExecutionStep(state, 'preflight', { status: 'done' });
    expect(state.history).toHaveLength(3);
    state = updateExecutionStep(state, 'addons', { notes: 'x' });
    state = updateExecutionStep(state, 'preflight', { notes: 'hello again' });
    expect(state.history).toHaveLength(5);
  });
});

describe('lifecycle day boundaries and cost', () => {
  const row = (version: string, standardSupportEnd: string, extendedSupportEnd: string): EksVersion => ({
    version, releaseDate: '2025-01-01', standardSupportEnd, extendedSupportEnd, sourceLabel: 'test', sourceUrl: 'https://example.test',
  });

  it('treats the end-of-standard-support day as extended, matching AWS billing', () => {
    const data = [row('1.34', '2026-12-02', '2027-12-02'), row('1.35', '2027-03-27', '2028-03-27')];
    expect(planningDefaults(data, new Date('2026-12-01T12:00:00Z')).extended).toEqual([]);
    expect(planningDefaults(data, new Date('2026-12-02T00:00:00Z')).extended).toEqual(['1.34']);
    expect(planningDefaults(data, new Date('2027-12-02T00:00:00Z')).supported).toEqual(['1.35']);
  });

  it('reports the premium over standard support alongside the total', () => {
    const exposure = calculateExtendedSupportFees(ALL_EKS_VERSIONS[0], 2, 1, new Date('2020-01-01T00:00:00Z'));
    expect(exposure.premiumFees).toBeCloseTo(exposure.totalFees * (0.5 / 0.6), 6);
  });
});

describe('route API removals', () => {
  it('lists only removals after the source and up to the target', () => {
    expect(routeDeprecationRules('1.34', '1.37')).toEqual([]);
    const route = routeDeprecationRules('1.24', '1.26');
    expect(route.length).toBeGreaterThan(0);
    expect(route.every(rule => rule.removedIn === '1.25' || rule.removedIn === '1.26')).toBe(true);
  });
});
