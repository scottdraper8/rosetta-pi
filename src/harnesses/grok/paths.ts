import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse as parsePath, relative, sep } from "node:path";
import { errorMessage, isWithin, realOrResolved } from "../../shared.js";
import { findRoot } from "../common/walk.js";
import type { DiscoveryContext, HomeResolution, ParseResult, Parsers } from "../types.js";
import { HOME, WORKSPACE } from "./profile.js";

export function grokHome(ctx: Pick<DiscoveryContext, "env" | "homeDir">): HomeResolution {
  const value = ctx.env[HOME.variable];
  const fromEnv = value !== undefined && value !== "";
  const path = fromEnv ? value : join(ctx.homeDir, HOME.defaultDir);
  let problem: string | undefined;
  try {
    if (!statSync(path).isDirectory()) problem = `${path} is not a directory`;
  } catch {}
  return {
    path,
    source: fromEnv ? "env" : "default",
    variable: fromEnv ? HOME.variable : undefined,
    usable: problem === undefined,
    problem,
  };
}

export function homePath(ctx: Pick<DiscoveryContext, "env" | "homeDir">): string {
  return grokHome(ctx).path;
}

function tempDirs(env: DiscoveryContext["env"]): Set<string> {
  const dirs = new Set<string>(WORKSPACE.tempDirs);
  for (const name of WORKSPACE.tempEnv) {
    const value = env[name];
    if (value) dirs.add(realOrResolved(value));
  }
  dirs.add(realOrResolved(tmpdir()));
  return dirs;
}

function isFsRoot(path: string): boolean {
  return parsePath(path).root === path;
}

/** Where Grok reads project content from: the repo root down to the real launch directory. */
export interface Workspace {
  /** Real launch directory. */
  cwd: string;
  /** Real workspace root: the repository root, else the launch directory. */
  root: string;
  /** The repository counts as one for hooks (none at `/`, at or above a temp dir, or at or above `$HOME`). */
  repo: boolean;
  /** Launched in `$HOME`, a filesystem root or a temp dir: no project hooks at all. */
  noProjectHooks: boolean;
  /** Directories from the root down to the launch directory. */
  dirs: string[];
  /** Root of the rules, skills, commands and MCP walk. */
  rulesRoot: string;
  /** Directories from the rules root down to the launch directory. */
  rulesDirs: string[];
}

/** Directories from `top` down to `bottom`; `[bottom]` when `top` is not an ancestor. */
function downFrom(top: string, bottom: string): string[] {
  if (!isWithin(top, bottom)) return [bottom];
  const dirs = [bottom];
  let dir = bottom;
  while (dir !== top) {
    const parent = dirname(dir);
    if (parent === dir) return [bottom];
    dir = parent;
    dirs.unshift(dir);
  }
  return dirs;
}

export function workspace(ctx: Pick<DiscoveryContext, "cwd" | "homeDir" | "env">): Workspace {
  const cwd = realOrResolved(ctx.cwd);
  const home = realOrResolved(ctx.homeDir);
  const temps = tempDirs(ctx.env);
  const found = findRoot(cwd, [WORKSPACE.repoMarker]);
  const atTemp = (path: string) => [...temps].some((temp) => isWithin(path, temp));
  const repo =
    found !== undefined &&
    !isFsRoot(found) &&
    !atTemp(found) &&
    !(isWithin(home, cwd) && isWithin(found, home));
  const root = repo ? found : cwd;
  const rulesRoot = found === undefined || found === home || isFsRoot(found) ? cwd : found;
  return {
    cwd,
    root,
    repo,
    noProjectHooks: cwd === home || isFsRoot(cwd) || temps.has(cwd),
    dirs: downFrom(root, cwd),
    rulesRoot,
    rulesDirs: downFrom(rulesRoot, cwd),
  };
}

/** The workspace root as spelled from the launch directory Pi reports, symlinks unresolved. */
export function launchSpelling(cwd: string, realRoot: string): string {
  const realCwd = realOrResolved(cwd);
  const below = relative(realRoot, realCwd);
  if (!below) return stripTrailing(cwd);
  if (below.startsWith("..")) return realRoot;
  const depth = below.split(sep).length;
  let spelled = stripTrailing(cwd);
  for (let i = 0; i < depth; i++) spelled = dirname(spelled);
  return spelled;
}

function stripTrailing(path: string): string {
  return path.length > 1 && path.endsWith(sep) ? path.slice(0, -1) : path;
}

export type TomlFile =
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | { kind: "ok"; value: Record<string, unknown> };

export function readToml(parse: Parsers, path: string): TomlFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { kind: "missing" }
      : { kind: "invalid", error: errorMessage(error) };
  }
  const parsed: ParseResult<Record<string, unknown>> = parse.toml(text);
  return parsed.ok ? { kind: "ok", value: parsed.value } : { kind: "invalid", error: parsed.error };
}
