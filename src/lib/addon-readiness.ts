import type { Addon } from '../app-v2/data/eks-data';
import { addonChecklistProgress, addonEvidenceIsStale, addonEvidenceMeta, addonIsNotUsed, type AddonChecklistState } from './addon-state';

/**
 * Add-on readiness is derived only from what the user recorded in this
 * browser: which add-ons they run, and which validation items they ticked for
 * the current upgrade target. The planner has no access to a cluster, so it
 * never asserts a pass or a failure on its own.
 */
export type AddonReadinessStatus = 'passed' | 'warning' | 'queued';

export interface AddonTargetVerdict {
  variant: 'passed' | 'warning' | 'blocked';
  label: string;
  detail: string;
}

export interface AddonReadiness {
  addon: Addon;
  status: AddonReadinessStatus;
  label: string;
  notUsed: boolean;
  stale: boolean;
  checkedCount: number;
  total: number;
  verdict: AddonTargetVerdict;
  /** Short notes worth carrying into an exported packet. */
  notes: string[];
}

export interface AddonFleetReadiness {
  rows: AddonReadiness[];
  status: AddonReadinessStatus;
  validated: number;
  inProgress: number;
  notStarted: number;
  stale: number;
  notUsed: number;
  checkedCount: number;
  total: number;
  complete: boolean;
  detail: string;
}

function versionMinor(version: string) {
  return Number(version.split('.').at(-1) ?? 0);
}

export function addonTargetVerdict(addon: Addon, targetVersion: string): AddonTargetVerdict {
  const target = versionMinor(targetVersion);
  const min = versionMinor(addon.minEksVersion);
  const max = versionMinor(addon.maxTestedVersion);
  if (target < min) {
    return {
      variant: 'blocked',
      label: 'Below supported range',
      detail: `Target EKS ${targetVersion} is below the modeled minimum EKS ${addon.minEksVersion}.`,
    };
  }
  if (target > max) {
    return {
      variant: 'blocked',
      label: 'Above tested range',
      detail: `Target EKS ${targetVersion} is above this add-on's modeled max tested EKS ${addon.maxTestedVersion}. Confirm support in the vendor docs before upgrading.`,
    };
  }
  if (target === max) {
    return {
      variant: 'warning',
      label: 'At max tested version',
      detail: `Target EKS ${targetVersion} is at the edge of the modeled tested range. Capture explicit rollout evidence.`,
    };
  }
  return {
    variant: 'passed',
    label: 'Inside tested range',
    detail: `Target EKS ${targetVersion} is within the modeled support band ${addon.minEksVersion}-${addon.maxTestedVersion}.`,
  };
}

export function addonReadiness(addon: Addon, state: AddonChecklistState, targetVersion: string): AddonReadiness {
  const progress = addonChecklistProgress(state, addon.id, addon.validationChecklist.length);
  const notUsed = addonIsNotUsed(state, addon.id);
  const stale = addonEvidenceIsStale(state, addon.id, targetVersion);
  const verdict = addonTargetVerdict(addon, targetVersion);
  const notes: string[] = [];
  if (!notUsed && verdict.variant === 'blocked') notes.push(verdict.label.toLowerCase());
  if (!notUsed && addon.retired) notes.push(addon.retired);

  let status: AddonReadinessStatus;
  let label: string;
  if (notUsed) {
    status = 'passed';
    label = 'Not in use';
  }
  else if (stale) {
    status = 'warning';
    const meta = addonEvidenceMeta(state, addon.id);
    label = `Stale evidence${meta ? ` (${meta})` : ''}`;
  }
  else if (progress.complete) {
    status = 'passed';
    label = 'Validated';
  }
  else if (progress.checkedCount > 0) {
    status = 'warning';
    label = 'In progress';
  }
  else {
    status = 'queued';
    label = 'Not checked';
  }

  return {
    addon,
    status,
    label,
    notUsed,
    stale,
    checkedCount: notUsed ? 0 : progress.checkedCount,
    total: notUsed ? 0 : progress.total,
    verdict,
    notes,
  };
}

export function addonFleetReadiness(addons: Addon[], state: AddonChecklistState, targetVersion: string): AddonFleetReadiness {
  const rows = addons.map(addon => addonReadiness(addon, state, targetVersion));
  const inUse = rows.filter(row => !row.notUsed);
  const validated = inUse.filter(row => row.status === 'passed').length;
  const stale = inUse.filter(row => row.stale).length;
  const inProgress = inUse.filter(row => row.status === 'warning' && !row.stale).length;
  const notStarted = inUse.filter(row => row.status === 'queued').length;
  const notUsed = rows.length - inUse.length;
  const checkedCount = inUse.reduce((sum, row) => sum + row.checkedCount, 0);
  const total = inUse.reduce((sum, row) => sum + row.total, 0);
  const complete = validated === inUse.length;
  const status: AddonReadinessStatus = complete
    ? 'passed'
    : stale > 0 || inProgress > 0 || validated > 0 ? 'warning' : 'queued';
  const parts = [`${validated}/${inUse.length} add-ons validated`, `checks ${checkedCount}/${total}`];
  if (stale > 0) parts.push(`${stale} stale`);
  if (notUsed > 0) parts.push(`${notUsed} not in use`);

  return {
    rows,
    status,
    validated,
    inProgress,
    notStarted,
    stale,
    notUsed,
    checkedCount,
    total,
    complete,
    detail: parts.join(' · '),
  };
}
