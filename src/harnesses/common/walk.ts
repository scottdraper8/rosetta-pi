import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isFile, realOrResolved } from "../../shared.js";

/** An entry whose presence marks a repository root. */
export interface RootMarker {
  name: string;
  /** When the entry is a directory, it counts only if it contains this entry (for example `HEAD` in `.git`). */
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

/** The nearest ancestor of the real path of `start` (inclusive) holding any of `markers`. */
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
  /** Resolved to its real path. */
  from: string;
  /** The last directory to include (resolved to its real path); undefined walks to the filesystem root. */
  to: string | undefined;
  /** Whether the filesystem root itself is included when the walk reaches it. */
  filesystemRoot: boolean;
}

/** Directories from `from` up to `to`, innermost first; `[from]` when `to` is not an ancestor of `from`. */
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

/** Existing files named `names` in each of `dirs`, in directory order, then name order. */
export function filesIn(dirs: readonly string[], names: readonly string[]): string[] {
  return dirs.flatMap((dir) => names.map((name) => join(dir, name)).filter(isFile));
}
