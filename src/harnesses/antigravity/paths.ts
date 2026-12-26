import { existsSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { asRecord } from "../../shared.js";
import type { DiscoveryContext, HomeResolution } from "../types.js";
import { HOME, PERSONAL, REPO } from "./profile.js";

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

/** The working directory as Go's os.Getwd reports it: $PWD when it names the same directory. */
export function workingDir(ctx: Pick<DiscoveryContext, "cwd" | "env">): string {
  const pwd = ctx.env.PWD;
  if (!pwd || !isAbsolute(pwd)) return ctx.cwd;
  try {
    const a = statSync(pwd);
    const b = statSync(ctx.cwd);
    return a.dev === b.dev && a.ino === b.ino ? pwd : ctx.cwd;
  } catch {
    return ctx.cwd;
  }
}

function isRepoMarker(dir: string, marker: (typeof REPO.markers)[number]): boolean {
  const path = join(dir, marker.name);
  try {
    if (!statSync(path).isDirectory()) return true;
  } catch {
    return false;
  }
  return marker.dirMustContain === undefined || existsSync(join(path, marker.dirMustContain));
}

export function repoRoot(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (let level = 0; level <= REPO.maxLevelsUp; level++) {
    if (REPO.markers.some((marker) => isRepoMarker(dir, marker))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

export function projectLevels(cwd: string): string[] {
  const start = resolve(cwd);
  const root = repoRoot(start);
  const levels = [start];
  for (let dir = start; root !== undefined && dir !== root; ) {
    dir = dirname(dir);
    levels.push(dir);
  }
  return levels.reverse();
}

function userName(ctx: Pick<DiscoveryContext, "env" | "platform">): string {
  const variable =
    ctx.platform === "win32" ? PERSONAL.userVariable.win32 : PERSONAL.userVariable.posix;
  const value = ctx.env[variable];
  if (value) return value;
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

export function personalAgentsDir(
  ctx: Pick<DiscoveryContext, "cwd" | "env" | "platform">,
): string | undefined {
  const start = workingDir(ctx);
  const root = repoRoot(start) ?? resolve(start);
  let template: unknown;
  try {
    template = asRecord(JSON.parse(readFileSync(join(root, PERSONAL.file), "utf8")))?.[
      PERSONAL.key
    ];
  } catch {
    return undefined;
  }
  if (typeof template !== "string" || template === "") return undefined;
  const user = userName(ctx);
  if (user === "") return undefined;
  return join(
    resolve(
      root,
      template.replace(PERSONAL.placeholder, () => user),
    ),
    PERSONAL.dir,
  );
}
