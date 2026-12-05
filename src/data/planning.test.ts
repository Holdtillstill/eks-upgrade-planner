import { describe, expect, it } from 'vitest';
import { planningDefaults, supportedVersionAt } from './planning';
import type { EksVersion } from './versions';

const row = (version: string, releaseDate: string, standardSupportEnd: string, extendedSupportEnd: string): EksVersion => ({
  version, releaseDate, standardSupportEnd, extendedSupportEnd, sourceLabel: 'test', sourceUrl: 'https://example.test',
});

const dataset = [
  row('1.31', '2024-09-26', '2025-11-26', '2026-11-26'),
  row('1.32', '2025-01-23', '2026-03-23', '2027-03-23'),
  row('1.34', '2025-10-02', '2026-12-02', '2027-12-02'),
  row('1.35', '2026-01-27', '2027-03-27', '2028-03-27'),
  row('1.36', '2026-06-02', '2027-08-02', '2028-08-02'),
  row('1.37', '2026-10-01', '2027-12-01', '2028-12-01'),
];

describe('planningDefaults', () => {
  it('derives baseline and target from lifecycle dates instead of fixed versions', () => {
    const defaults = planningDefaults(dataset, new Date('2026-12-05T00:00:00Z'));
    expect(defaults.latest).toBe('1.37');
    expect(defaults.target).toBe('1.37');
    expect(defaults.baseline).toBe('1.32');
    expect(defaults.extended).toEqual(['1.32', '1.34']);
    expect(defaults.gateVersions).toEqual(['1.37', '1.36', '1.35', '1.34']);
    expect(supportedVersionAt(defaults, 99)).toBe('1.37');
  });

  it('moves forward automatically when a new release lands and old ones expire', () => {
    const next = [...dataset, row('1.38', '2027-02-01', '2028-04-01', '2029-04-01')];
    const defaults = planningDefaults(next, new Date('2027-04-01T00:00:00Z'));
    expect(defaults.target).toBe('1.38');
    expect(defaults.baseline).toBe('1.34');
    expect(defaults.supported).not.toContain('1.32');
  });

  it('sorts numerically, not lexically', () => {
    const defaults = planningDefaults([row('1.9', '2020-01-01', '2099-01-01', '2099-06-01'), row('1.10', '2020-06-01', '2099-01-01', '2099-06-01')], new Date('2026-01-01T00:00:00Z'));
    expect(defaults.latest).toBe('1.10');
  });
});
