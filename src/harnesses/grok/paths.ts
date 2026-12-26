import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from "node:path";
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

export interface Workspace {
  cwd: string;
  root: string;
  unopenable: string | undefined;
  worktreeMoved: boolean;
  repo: boolean;
  noProjectHooks: boolean;
  dirs: string[];
  rulesRoot: string;
  rulesDirs: string[];
}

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

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function unquote(raw: string): string {
  let out = "";
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i] as string;
    if (char === '"') quoted = !quoted;
    else if (char === "\\" && i + 1 < raw.length) {
      const next = raw[++i] as string;
      out += next === "n" ? "\n" : next === "t" ? "\t" : next;
    } else if (!quoted && (char === "#" || char === ";")) break;
    else out += char;
  }
  return out.trim();
}

function gitValues(text: string | undefined, want: { section: string; key: string }): string[] {
  const values: string[] = [];
  let section = "";
  for (const line of (text ?? "").split(/\r?\n/)) {
    let rest = line.trim();
    const header = /^\[\s*([A-Za-z0-9.-]+)(\s+"[^"]*")?\s*\]/.exec(rest);
    if (header) {
      section = header[2] ? "" : (header[1] as string).toLowerCase();
      rest = rest.slice(header[0].length).trim();
    }
    const entry = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=(.*))?$/.exec(rest);
    if (!entry || section !== want.section || (entry[1] as string).toLowerCase() !== want.key)
      continue;
    values.push(entry[2] === undefined ? "true" : unquote(entry[2]));
  }
  return values;
}

function gitDirOf(root: string): { gitDir: string; gitFile: string | undefined } | string {
  const dotGit = join(root, WORKSPACE.repoMarker.name);
  let gitDir = dotGit;
  let gitFile: string | undefined;
  try {
    if (!statSync(dotGit).isDirectory()) {
      gitFile = dotGit;
      const line = (readText(dotGit) ?? "").split(/\r?\n/)[0] ?? "";
      if (!line.startsWith(WORKSPACE.gitFilePrefix)) return `invalid gitfile format: ${dotGit}`;
      gitDir = resolve(root, line.slice(WORKSPACE.gitFilePrefix.length).trim());
    }
  } catch {
    return `not a git repository: ${dotGit}`;
  }
  try {
    statSync(join(gitDir, WORKSPACE.repoMarker.dirMustContain));
  } catch {
    return `not a git repository: ${gitDir}`;
  }
  return { gitDir, gitFile };
}

function worktreeMoved(root: string, gitDir: string): boolean {
  const configs = [join(gitDir, WORKSPACE.gitConfig)];
  const common = readText(join(gitDir, WORKSPACE.commonDirFile))?.trim();
  if (common) configs.unshift(join(resolve(gitDir, common), WORKSPACE.gitConfig));
  const values = configs.flatMap((path) => gitValues(readText(path), WORKSPACE.worktreeKey));
  const value = values.at(-1);
  return value !== undefined && realOrResolved(resolve(gitDir, value)) !== root;
}

function gitTrue(value: string | undefined): boolean {
  return value !== undefined && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function protectedConfigs(ctx: Pick<DiscoveryContext, "homeDir" | "env">): string[] {
  const env = ctx.env;
  const system = gitTrue(env[WORKSPACE.noSystemGitConfigEnv])
    ? []
    : [env[WORKSPACE.systemGitConfigEnv] || WORKSPACE.systemGitConfig];
  const xdg = env[WORKSPACE.xdgConfigEnv] || join(ctx.homeDir, WORKSPACE.xdgDefaultDir);
  const global = env[WORKSPACE.globalGitConfigEnv]
    ? [env[WORKSPACE.globalGitConfigEnv] as string]
    : [
        join(xdg, WORKSPACE.xdgGitConfig),
        ...WORKSPACE.globalGitConfigs.map((name) => join(ctx.homeDir, name)),
      ];
  return [...system, ...global];
}

function ownedByUser(path: string, env: DiscoveryContext["env"]): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return true;
  try {
    const owner = statSync(path).uid;
    return owner === uid || (uid === 0 && env[WORKSPACE.sudoUidEnv] === String(owner));
  } catch {
    return true;
  }
}

function safeDirectory(root: string, ctx: Pick<DiscoveryContext, "homeDir" | "env">): boolean {
  let safe = false;
  for (const path of protectedConfigs(ctx)) {
    for (const raw of gitValues(readText(path), WORKSPACE.safeDirectoryKey)) {
      if (raw === "") safe = false;
      else if (raw === "*") safe = true;
      else {
        const value = raw.startsWith("~/") ? join(ctx.homeDir, raw.slice(2)) : raw;
        if (!isAbsolute(value)) continue;
        if (value.endsWith("/*")) {
          if (isWithin(realOrResolved(value.slice(0, -2)), root)) safe = true;
        } else if (realOrResolved(value) === root) safe = true;
      }
    }
  }
  return safe;
}

function openProblem(
  root: string,
  ctx: Pick<DiscoveryContext, "homeDir" | "env">,
): { problem: string | undefined; moved: boolean } {
  const found = gitDirOf(root);
  if (typeof found === "string") return { problem: found, moved: false };
  const owned = [found.gitFile, root, found.gitDir].every(
    (path) => path === undefined || ownedByUser(path, ctx.env),
  );
  if (!owned && !safeDirectory(root, ctx))
    return { problem: `detected dubious ownership in repository at '${root}'`, moved: false };
  return { problem: undefined, moved: worktreeMoved(root, found.gitDir) };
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
  const opened =
    found === undefined ? { problem: undefined, moved: false } : openProblem(found, ctx);
  return {
    cwd,
    root,
    unopenable: repo ? opened.problem : undefined,
    worktreeMoved: opened.moved,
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
