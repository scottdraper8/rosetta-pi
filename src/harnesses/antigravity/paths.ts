import { join } from "node:path";
import { realOrResolved } from "../../shared.js";
import { ancestorDirs, findRoot } from "../common/walk.js";
import type { DiscoveryContext, HomeResolution } from "../types.js";
import { HOME, REPO } from "./profile.js";

/** `~/.gemini`; Antigravity documents no override for discovery. */
export function antigravityHome(ctx: Pick<DiscoveryContext, "homeDir">): HomeResolution {
  return {
    path: join(ctx.homeDir, HOME.defaultDir),
    source: "default",
    variable: undefined,
    usable: true,
    problem: undefined,
  };
}

/** The nearest ancestor holding a `.git` entry or a `.jj` folder. */
export function repoRoot(cwd: string): string | undefined {
  return findRoot(cwd, REPO.markers);
}

/** The repository root down to cwd (outermost first); cwd alone outside a repository. */
export function projectLevels(cwd: string): string[] {
  const real = realOrResolved(cwd);
  return ancestorDirs({ from: real, to: repoRoot(real) ?? real, filesystemRoot: true }).reverse();
}
