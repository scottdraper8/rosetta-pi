import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  asRecord,
  errorMessage,
  isDirectory,
  isFile,
  isWithin,
  realOrResolved,
} from "../../shared.js";
import { ancestorDirs } from "../common/walk.js";
import type { Diagnostic, DiscoveryContext, HomeResolution, Parsers } from "../types.js";
import { FEATURES, HOME, LAYERS, REQUIREMENTS } from "./profile.js";

type Env = Readonly<Record<string, string | undefined>>;

export function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "codex", kind, path, subject, message };
}

/**
 * `$CODEX_HOME` as written (only an empty value counts as unset), resolved against the working
 * directory and canonicalized; it must be an existing directory. Otherwise `~/.codex`, unchecked.
 */
export function codexHome(ctx: { env: Env; homeDir: string; cwd: string }): HomeResolution {
  const value = ctx.env[HOME.variable];
  if (value === undefined || value === "")
    return {
      path: join(ctx.homeDir, HOME.defaultDir),
      source: "default",
      variable: undefined,
      usable: true,
      problem: undefined,
    };
  const written = resolve(ctx.cwd, value);
  const unusable = (problem: string): HomeResolution => ({
    path: written,
    source: "env",
    variable: HOME.variable,
    usable: false,
    problem,
  });
  let path: string;
  try {
    path = realpathSync(written);
  } catch (error) {
    return unusable(`${HOME.variable} does not exist: ${errorMessage(error)}`);
  }
  if (!isDirectory(path)) return unusable(`${HOME.variable} is not a directory`);
  return { path, source: "env", variable: HOME.variable, usable: true, problem: undefined };
}

export interface TomlFile {
  path: string;
  exists: boolean;
  data: Record<string, unknown>;
  error: string | undefined;
}

export function readToml(path: string, parse: Parsers): TomlFile {
  if (!isFile(path)) return { path, exists: false, data: {}, error: undefined };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { path, exists: true, data: {}, error: errorMessage(error) };
  }
  const parsed = parse.toml(text);
  return parsed.ok
    ? { path, exists: true, data: parsed.value, error: undefined }
    : { path, exists: true, data: {}, error: parsed.error };
}

export type LayerKind = "system" | "user" | "project";

export interface ConfigLayer {
  kind: LayerKind;
  /** The layer's config folder: /etc/codex, $CODEX_HOME, or a project `.codex`. */
  folder: string;
  configPath: string;
  /** Where the layer's hooks.json is read; a linked worktree reads its main checkout's. */
  hooksFolder: string;
  config: Record<string, unknown>;
  error: string | undefined;
  /** Set for a project layer Codex does not trust; such a layer contributes nothing. */
  disabledReason: string | undefined;
  managed: boolean;
}

export interface ConfigStack {
  home: HomeResolution;
  /** Lowest precedence first, untrusted project layers included. */
  layers: readonly ConfigLayer[];
  projectRoot: string;
  diagnostics: readonly Diagnostic[];
}

type Ctx = Pick<DiscoveryContext, "cwd" | "homeDir" | "env" | "platform" | "parse">;

export function systemDir(ctx: Pick<DiscoveryContext, "env" | "platform">): string {
  if (ctx.platform !== "win32") return LAYERS.systemDir;
  return join(ctx.env.ProgramData || LAYERS.windowsProgramData, ...LAYERS.windowsSystemDir);
}

/** Merges `overlay` into `base`: tables merge key by key, anything else replaces. */
export function mergeToml(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    const left = asRecord(out[key]);
    const right = asRecord(value);
    out[key] = left && right ? mergeToml(left, right) : value;
  }
  return out;
}

export function enabledLayers(stack: ConfigStack): ConfigLayer[] {
  return stack.layers.filter((layer) => layer.disabledReason === undefined);
}

/** The effective config: every enabled layer merged in precedence order. */
export function mergedConfig(stack: ConfigStack): Record<string, unknown> {
  return enabledLayers(stack).reduce<Record<string, unknown>>(
    (merged, layer) => mergeToml(merged, layer.config),
    {},
  );
}

function rootMarkers(merged: Record<string, unknown>, diagnostics: Diagnostic[]): string[] {
  const value = merged[LAYERS.rootMarkersKey];
  if (value === undefined) return [...LAYERS.defaultRootMarkers];
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string"))
    return value as string[];
  diagnostics.push(
    diagnostic(
      "invalid",
      undefined,
      LAYERS.rootMarkersKey,
      `${LAYERS.rootMarkersKey} must be an array of strings; the default is used`,
    ),
  );
  return [...LAYERS.defaultRootMarkers];
}

function isGitMarker(dir: string): boolean {
  const path = join(dir, LAYERS.gitMarker);
  try {
    return statSync(path).isDirectory() ? existsSync(join(path, LAYERS.gitHead)) : true;
  } catch {
    return false;
  }
}

/** The nearest ancestor of `cwd` holding a marker (a `.git` directory only with HEAD); undefined when none. */
export function projectRootOf(cwd: string, markers: readonly string[]): string | undefined {
  if (markers.length === 0) return undefined;
  for (const dir of ancestorDirs({ from: cwd, to: undefined, filesystemRoot: true })) {
    for (const marker of markers) {
      if (marker === LAYERS.gitMarker ? isGitMarker(dir) : existsSync(join(dir, marker)))
        return dir;
    }
  }
  return undefined;
}

/** The nearest ancestor holding `.git` as a file or as a directory with HEAD. */
function checkoutRootOf(cwd: string): string | undefined {
  for (const dir of ancestorDirs({ from: cwd, to: undefined, filesystemRoot: true }))
    if (isGitMarker(dir)) return dir;
  return undefined;
}

function gitdirOf(dotGit: string): string | undefined {
  try {
    const text = readFileSync(dotGit, "utf8").trim();
    const match = /^gitdir:\s*(.+)$/.exec(text);
    return match?.[1] ? resolve(dirname(dotGit), match[1].trim()) : undefined;
  } catch {
    return undefined;
  }
}

function realOf(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** The main checkout of a linked worktree, or the checkout itself; undefined outside a repository. */
function repoRootOf(cwd: string): string | undefined {
  const checkout = checkoutRootOf(cwd);
  if (!checkout) return undefined;
  const dotGit = join(checkout, LAYERS.gitMarker);
  try {
    const stat = lstatSync(dotGit);
    if (stat.isDirectory()) return checkout;
    if (!stat.isFile()) return undefined;
  } catch {
    return undefined;
  }
  const gitDir = gitdirOf(dotGit);
  const realGitDir = gitDir && isDirectory(gitDir) ? realOf(gitDir) : undefined;
  if (!realGitDir || basename(dirname(realGitDir)) !== "worktrees") return undefined;
  const commonDir = dirname(dirname(realGitDir));
  const backlink = (() => {
    try {
      return readFileSync(join(realGitDir, "gitdir"), "utf8").trim();
    } catch {
      return "";
    }
  })();
  const registered = backlink ? resolve(realGitDir, backlink) : "";
  if (basename(registered) !== LAYERS.gitMarker) return undefined;
  if (realOf(dirname(registered)) !== realOf(checkout)) return undefined;
  const common = (() => {
    try {
      return readFileSync(join(realGitDir, "commondir"), "utf8").trim();
    } catch {
      return "";
    }
  })();
  if (!common || realOf(resolve(realGitDir, common)) !== commonDir) return undefined;
  const mainRoot = dirname(commonDir);
  const mainDotGit = join(mainRoot, LAYERS.gitMarker);
  const mainGitDir = isDirectory(mainDotGit) ? mainDotGit : gitdirOf(mainDotGit);
  return mainGitDir && realOf(mainGitDir) === commonDir ? mainRoot : undefined;
}

function trustKeys(path: string, platform: NodeJS.Platform): string[] {
  const fold = (key: string) => (platform === "win32" ? key.toLowerCase() : key);
  const keys = [fold(realOrResolved(path)), fold(path)];
  return keys[0] === keys[1] ? [keys[0] as string] : keys;
}

function trustLevel(
  projects: Record<string, unknown>,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  const levelOf = (entry: unknown) => {
    const level = asRecord(entry)?.[LAYERS.trustKey];
    return level === LAYERS.trusted || level === LAYERS.untrusted ? level : undefined;
  };
  const exact = levelOf(projects[key]);
  if (exact || platform !== "win32") return exact;
  const folded = Object.keys(projects)
    .filter((name) => name.toLowerCase() === key && levelOf(projects[name]) !== undefined)
    .sort()[0];
  return folded === undefined ? undefined : levelOf(projects[folded]);
}

interface TrustContext {
  projects: Record<string, unknown>;
  rootKeys: string[];
  repoKeys: string[];
  fallbackKey: string;
  userConfig: string;
  platform: NodeJS.Platform;
}

/** Why Codex disables the project layer at `dir`, or undefined when it trusts it. */
function disabledReason(dir: string, trust: TrustContext): string | undefined {
  const keys = [...trustKeys(dir, trust.platform), ...trust.rootKeys, ...trust.repoKeys];
  for (const key of keys) {
    const level = trustLevel(trust.projects, key, trust.platform);
    if (level === LAYERS.trusted) return undefined;
    if (level === LAYERS.untrusted)
      return `${key} is marked as untrusted in the Codex configuration, so its project config, hooks and skills are not loaded`;
  }
  return `Codex loads project config, hooks and skills only after ${trust.fallbackKey} is added as a trusted project in ${trust.userConfig}`;
}

/** The managed hooks and hook switch of `/etc/codex/requirements.toml`. */
export interface Requirements {
  path: string;
  managedOnly: boolean;
  hooks: Record<string, unknown> | undefined;
  /** The `[hooks.state]` key source of the managed hooks. */
  hooksSource: string;
  error: string | undefined;
}

export function requirements(ctx: Ctx): Requirements {
  const file = readToml(join(systemDir(ctx), LAYERS.requirementsFile), ctx.parse);
  const hooks = asRecord(file.data[REQUIREMENTS.hooksKey]);
  const dirKey =
    ctx.platform === "win32" ? REQUIREMENTS.windowsManagedDirKey : REQUIREMENTS.managedDirKey;
  const dir = hooks?.[dirKey];
  return {
    path: file.path,
    managedOnly: file.data[REQUIREMENTS.managedOnlyKey] === true,
    hooks,
    hooksSource: typeof dir === "string" && isAbsolute(dir) ? dir : file.path,
    error: file.error,
  };
}

/** The config layers Codex builds for a session in `ctx.cwd`. */
export function configStack(ctx: Ctx): ConfigStack {
  const home = codexHome(ctx);
  const diagnostics: Diagnostic[] = [];
  const cwd = realOrResolved(ctx.cwd);
  if (!home.usable) {
    diagnostics.push(
      diagnostic("invalid", home.path, HOME.variable, `Codex would not start: ${home.problem}`),
    );
    return { home, layers: [], projectRoot: cwd, diagnostics };
  }
  const layer = (kind: LayerKind, folder: string, managed: boolean): ConfigLayer => {
    const file = readToml(join(folder, HOME.configFile), ctx.parse);
    if (file.error) diagnostics.push(diagnostic("invalid", file.path, undefined, file.error));
    return {
      kind,
      folder,
      configPath: file.path,
      hooksFolder: folder,
      config: file.data,
      error: file.error,
      disabledReason: undefined,
      managed,
    };
  };
  const system = layer("system", systemDir(ctx), true);
  const user = layer("user", home.path, false);
  const base = mergeToml(system.config, user.config);
  const discovered = projectRootOf(cwd, rootMarkers(base, diagnostics));
  const projectRoot = discovered ?? cwd;
  const repoRoot = repoRootOf(cwd);
  const checkoutRoot = checkoutRootOf(cwd);
  const rootKeys = trustKeys(projectRoot, ctx.platform);
  const repoKeys = repoRoot ? trustKeys(repoRoot, ctx.platform) : [];
  const trust: TrustContext = {
    projects: asRecord(base[LAYERS.projectsKey]) ?? {},
    rootKeys,
    repoKeys,
    fallbackKey: repoKeys[0] ?? (rootKeys[0] as string),
    userConfig: user.configPath,
    platform: ctx.platform,
  };
  const homeReal = realOrResolved(home.path);
  const layers: ConfigLayer[] = [system, user];
  const dirs = ancestorDirs({ from: cwd, to: projectRoot, filesystemRoot: true }).reverse();
  for (const dir of dirs) {
    const folder = join(dir, LAYERS.projectDir);
    if (!isDirectory(folder)) continue;
    if (folder === home.path || realOrResolved(folder) === homeReal) continue;
    const reason = disabledReason(dir, trust);
    const file = readToml(join(folder, HOME.configFile), ctx.parse);
    let config = file.data;
    let hooksFolder = folder;
    if (checkoutRoot && repoRoot && checkoutRoot !== repoRoot && isWithin(checkoutRoot, dir)) {
      hooksFolder = join(repoRoot, relative(checkoutRoot, dir), LAYERS.projectDir);
      const root = readToml(join(hooksFolder, HOME.configFile), ctx.parse);
      const { hooks: _local, ...rest } = config;
      config = root.data.hooks === undefined ? rest : { ...rest, hooks: root.data.hooks };
    }
    if (reason === undefined && file.error)
      diagnostics.push(diagnostic("invalid", file.path, undefined, file.error));
    if (reason !== undefined) diagnostics.push(diagnostic("untrusted", folder, undefined, reason));
    layers.push({
      kind: "project",
      folder,
      configPath: file.path,
      hooksFolder,
      config: reason === undefined ? config : {},
      error: file.error,
      disabledReason: reason,
      managed: false,
    });
  }
  return { home, layers, projectRoot, diagnostics };
}

/** Whether Codex hooks are switched on: `features.hooks`, else the legacy `features.codex_hooks`. */
export function hooksFeature(stack: ConfigStack): { enabled: boolean; key: string | undefined } {
  const features = asRecord(mergedConfig(stack)[FEATURES.table]) ?? {};
  let enabled: boolean = FEATURES.defaultEnabled;
  let key: string | undefined;
  for (const name of FEATURES.keys) {
    const value = features[name];
    if (typeof value === "boolean") {
      enabled = value;
      key = `${FEATURES.table}.${name}`;
    }
  }
  return { enabled, key };
}
