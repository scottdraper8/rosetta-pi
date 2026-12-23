import { isDirectory, realOrResolved } from "../../shared.js";
import type { HarnessId, ScanPolicy, Scope, SkillRoot } from "../types.js";

/** A scan policy with every field stated; nothing is defaulted, so each harness spells out its rule. */
export function scanPolicy(policy: ScanPolicy): ScanPolicy {
  return { ...policy, skipNames: [...policy.skipNames] };
}

/** One skill per `<root>/<name>/SKILL.md`, hidden folders skipped, symlinked folders followed. */
export const ONE_LEVEL: ScanPolicy = Object.freeze({
  maxDepth: 1,
  descendPastSkill: false,
  skipHidden: true,
  skipNames: Object.freeze([]) as readonly string[],
  followSymlinks: true,
  versionedPackages: false,
});

/** Existing directories among `paths` as skill roots, in the given order, each real path once. */
export function skillRoots(
  harness: HarnessId,
  scope: Scope,
  paths: readonly string[],
  scan: ScanPolicy,
  seen: Set<string> = new Set(),
): SkillRoot[] {
  const roots: SkillRoot[] = [];
  for (const path of paths) {
    if (!isDirectory(path)) continue;
    const real = realOrResolved(path);
    if (seen.has(real)) continue;
    seen.add(real);
    roots.push({ harness, path, scope, scan });
  }
  return roots;
}
