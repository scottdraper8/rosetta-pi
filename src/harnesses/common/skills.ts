import { isDirectory, realOrResolved } from "../../shared.js";
import type { HarnessId, ScanPolicy, Scope, SkillRoot } from "../types.js";

export function scanPolicy(policy: ScanPolicy): ScanPolicy {
  return { ...policy, skipNames: [...policy.skipNames] };
}

export const ONE_LEVEL: ScanPolicy = Object.freeze({
  maxDepth: 1,
  descendPastSkill: false,
  skipHidden: true,
  skipNames: Object.freeze([]) as readonly string[],
  followSymlinks: true,
  versionedPackages: false,
});

export function skillRoots(
  harness: HarnessId,
  scope: Scope,
  paths: readonly string[],
  scan: ScanPolicy,
  seen: Set<string> = new Set(),
  bundled = false,
): SkillRoot[] {
  const roots: SkillRoot[] = [];
  for (const path of paths) {
    if (!isDirectory(path)) continue;
    const real = realOrResolved(path);
    if (seen.has(real)) continue;
    seen.add(real);
    roots.push({ harness, path, scope, scan, ...(bundled ? { bundled: true as const } : {}) });
  }
  return roots;
}
