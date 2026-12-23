import { type Dirent, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ScanPolicy } from "./harnesses/types.js";
import { isFile } from "./shared.js";

const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

interface Version {
  name: string;
  core: [number, number, number];
  pre: string[] | undefined;
}

function parseVersion(name: string): Version | undefined {
  const match = SEMVER.exec(name);
  if (!match) return undefined;
  return {
    name,
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4]?.split("."),
  };
}

function comparePre(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNum = /^\d+$/.test(left);
    const rightNum = /^\d+$/.test(right);
    if (leftNum && rightNum) {
      const diff = Number(left) - Number(right);
      if (diff !== 0) return diff;
    } else if (leftNum !== rightNum) return leftNum ? -1 : 1;
    else if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (!a.pre && !b.pre) return 0;
  if (!a.pre) return 1;
  if (!b.pre) return -1;
  return comparePre(a.pre, b.pre);
}

/** The highest stable version, else the highest prerelease. */
export function selectVersion(names: readonly string[]): string | undefined {
  const versions = names.flatMap((name) => parseVersion(name) ?? []);
  const stable = versions.filter((version) => !version.pre);
  const pool = stable.length ? stable : versions;
  return pool.sort(compareVersions).at(-1)?.name;
}

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  } catch {
    return [];
  }
}

function childDirs(dir: string, policy: ScanPolicy): string[] {
  const dirs: string[] = [];
  for (const entry of entries(dir)) {
    if (policy.skipHidden && entry.name.startsWith(".")) continue;
    if (policy.skipNames.includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) dirs.push(path);
    else if (entry.isSymbolicLink() && policy.followSymlinks) {
      try {
        if (statSync(path).isDirectory()) dirs.push(path);
      } catch {}
    }
  }
  return dirs;
}

/** SKILL.md files under `root`, in sorted walk order, as the harness's scan policy finds them. */
export function scanSkills(root: string, policy: ScanPolicy): string[] {
  const found: string[] = [];
  const visited = new Set<string>();
  const visit = (dir: string, depth: number) => {
    let real: string;
    try {
      real = realpathSync(dir);
    } catch {
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);
    let children = childDirs(dir, policy);
    const skill = join(dir, "SKILL.md");
    const isSkill = depth >= 1 && isFile(skill);
    if (isSkill) found.push(skill);
    if (!isSkill && depth >= 1 && policy.versionedPackages) {
      const names = children.map((child) => child.slice(dir.length + 1));
      const chosen = selectVersion(names);
      if (chosen) {
        const versionDir = join(dir, chosen);
        const versioned = join(versionDir, "SKILL.md");
        if (isFile(versioned)) found.push(versioned);
        children = children.filter(
          (child) => parseVersion(child.slice(dir.length + 1)) === undefined,
        );
        if (!policy.descendPastSkill) return;
      }
    }
    if (isSkill && !policy.descendPastSkill) return;
    if (depth >= policy.maxDepth) return;
    for (const child of children) visit(child, depth + 1);
  };
  visit(root, 0);
  return found;
}
