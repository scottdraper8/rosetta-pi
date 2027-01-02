import { type Dirent, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isFile, realOrResolved } from "../../shared.js";

export interface RootMarker {
  name: string;
  dirMustContain: string | undefined;
}

function isMarker(dir: string, marker: RootMarker): boolean {
  const path = join(dir, marker.name);
  if (!existsSync(path)) return false;
  if (marker.dirMustContain === undefined) return true;
  try {
    return statSync(path).isDirectory() ? existsSync(join(path, marker.dirMustContain)) : true;
  } catch {
    return false;
  }
}

export function findRoot(start: string, markers: readonly RootMarker[]): string | undefined {
  if (markers.length === 0) return undefined;
  let dir = realOrResolved(start);
  for (;;) {
    if (markers.some((marker) => isMarker(dir, marker))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export interface AncestorRange {
  from: string;
  to: string | undefined;
  filesystemRoot: boolean;
}

export function ancestorDirs(range: AncestorRange): string[] {
  const start = realOrResolved(range.from);
  const stop = range.to === undefined ? undefined : realOrResolved(range.to);
  const dirs: string[] = [];
  let dir = start;
  for (;;) {
    const parent = dirname(dir);
    const atRoot = parent === dir;
    if (!atRoot || range.filesystemRoot) dirs.push(dir);
    if (dir === stop) return dirs;
    if (atRoot) return stop === undefined ? dirs : [start];
    dir = parent;
  }
}

export function filesIn(dirs: readonly string[], names: readonly string[]): string[] {
  return dirs.flatMap((dir) => names.map((name) => join(dir, name)).filter(isFile));
}

/**
 * Folders below root, breadth first, leaving out hidden folders, node_modules and symbolic links,
 * up to limit folders; truncated says whether more were left unvisited.
 */
export function foldersBelow(root: string, limit: number): { dirs: string[]; truncated: boolean } {
  const dirs: string[] = [];
  const queue = [realOrResolved(root)];
  while (queue.length) {
    const dir = queue.shift() as string;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules")
        continue;
      if (dirs.length === limit) return { dirs, truncated: true };
      const path = join(dir, entry.name);
      dirs.push(path);
      queue.push(path);
    }
  }
  return { dirs, truncated: false };
}
