import { eksVersions, type EksVersion } from './versions';

/**
 * Planning defaults derived from the lifecycle dataset instead of hard-coded
 * version strings. When the scheduled data refresh adds a new EKS release (or a
 * version moves from standard to extended support), every default in the UI —
 * the baseline banner, planner/cost/guide selections, sample fleet rows — moves
 * with it without any code change.
 */

export function compareEksVersions(a: string, b: string) {
  const [aMajor, aMinor] = a.split('.').map(Number);
  const [bMajor, bMinor] = b.split('.').map(Number);
  return aMajor === bMajor ? aMinor - bMinor : aMajor - bMajor;
}

function isoToday(now: Date) {
  return now.toISOString().slice(0, 10);
}

export type PlanningDefaults = {
  /** Newest EKS minor in the dataset. Default upgrade target. */
  latest: string;
  /** Oldest version that still has (paid) extended support: the most urgent upgrade source. */
  baseline: string;
  /** Default upgrade target for planner, guides, scanner and add-on checks. */
  target: string;
  /** Up to four newest versions that are not end of life, newest first. */
  gateVersions: string[];
  /** Non-EOL versions, oldest first. */
  supported: string[];
  /** Versions currently in extended support, oldest first. */
  extended: string[];
};

export function planningDefaults(versions: EksVersion[] = eksVersions, now = new Date()): PlanningDefaults {
  const today = isoToday(now);
  const ascending = [...versions].sort((a, b) => compareEksVersions(a.version, b.version));
  const latest = ascending.at(-1)?.version ?? '';
  const supported = ascending.filter(version => version.extendedSupportEnd >= today);
  const extended = supported.filter(version => version.standardSupportEnd < today);
  const standard = supported.filter(version => version.standardSupportEnd >= today);
  const baseline = extended[0]?.version ?? standard[0]?.version ?? latest;

  return {
    latest,
    baseline,
    target: latest,
    gateVersions: [...supported].reverse().slice(0, 4).map(version => version.version),
    supported: supported.map(version => version.version),
    extended: extended.map(version => version.version),
  };
}

/** Pick the n-th supported version (oldest first), clamped to the list bounds. */
export function supportedVersionAt(defaults: PlanningDefaults, index: number) {
  const list = defaults.supported.length > 0 ? defaults.supported : [defaults.latest];
  return list[Math.min(Math.max(index, 0), list.length - 1)];
}

export const PLANNING_DEFAULTS = planningDefaults();
