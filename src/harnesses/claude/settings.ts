import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord, errorMessage, isFile, realOrResolved } from "../../shared.js";
import { findRoot } from "../common/walk.js";
import type { DiscoveryContext, HomeResolution } from "../types.js";
import { HOME, SETTINGS, type SettingsLayer, SKILLS } from "./profile.js";

type HomeContext = Pick<DiscoveryContext, "env" | "homeDir"> &
  Partial<Pick<DiscoveryContext, "platform" | "systemRoot">>;

function managedEnv(ctx: HomeContext, name: string): string | undefined {
  let value: string | undefined;
  for (const path of managedFiles(ctx)) {
    const set = asRecord(readSettings(path, "managed")?.data?.[SETTINGS.envKey])?.[name];
    if (typeof set === "string") value = set;
  }
  return value;
}

/** `$CLAUDE_CONFIG_DIR` as written (no `~` expansion), else `~/.claude`. */
export function claudeHome(ctx: HomeContext): HomeResolution {
  const value = managedEnv(ctx, HOME.variable) ?? ctx.env[HOME.variable];
  if (value)
    return {
      path: value,
      source: "env",
      variable: HOME.variable,
      usable: true,
      problem: undefined,
    };
  return {
    path: join(ctx.homeDir, HOME.defaultDir),
    source: "default",
    variable: undefined,
    usable: true,
    problem: undefined,
  };
}

export function claudeConfigFile(ctx: HomeContext): string {
  const home = claudeHome(ctx);
  return home.source === "env"
    ? join(home.path, HOME.configFile)
    : join(ctx.homeDir, HOME.configFile);
}

export function repoRoot(cwd: string): string | undefined {
  return findRoot(cwd, [{ name: SKILLS.repoMarker, dirMustContain: undefined }]);
}

export interface SettingsFile {
  path: string;
  layer: SettingsLayer;
  data: Record<string, unknown> | undefined;
  error: string | undefined;
}

function readSettings(path: string, layer: SettingsLayer): SettingsFile | undefined {
  if (!isFile(path)) return undefined;
  try {
    const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    if (!text.trim()) return { path, layer, data: {}, error: undefined };
    const data = asRecord(JSON.parse(text));
    return data
      ? { path, layer, data, error: undefined }
      : { path, layer, data: undefined, error: "settings file is not a JSON object" };
  } catch (error) {
    return { path, layer, data: undefined, error: errorMessage(error) };
  }
}

export function managedDir(ctx: Pick<HomeContext, "platform" | "systemRoot">): string {
  const platform = ctx.platform ?? process.platform;
  const dir =
    platform === "darwin"
      ? SETTINGS.managedDir.darwin
      : platform === "win32"
        ? SETTINGS.managedDir.win32
        : SETTINGS.managedDir.linux;
  return ctx.systemRoot === undefined ? dir : join(ctx.systemRoot, dir);
}

function managedFiles(ctx: Pick<HomeContext, "platform" | "systemRoot">): string[] {
  const dir = managedDir(ctx);
  const files = [join(dir, SETTINGS.managedFile)];
  const dropIns = join(dir, SETTINGS.managedDropIns);
  try {
    for (const name of readdirSync(dropIns).sort())
      if (name.endsWith(".json") && !name.startsWith(".")) files.push(join(dropIns, name));
  } catch {}
  return files;
}

export function localSettingsFiles(ctx: DiscoveryContext): string[] {
  const cwd = realOrResolved(ctx.cwd);
  const root = repoRoot(cwd);
  const inRepo =
    root !== undefined && root !== realOrResolved(ctx.homeDir) && ctx.platform !== "win32";
  if (!inRepo) return [join(cwd, SETTINGS.localFile)];
  return root === cwd
    ? [join(root, SETTINGS.localFile)]
    : [join(root, SETTINGS.localFile), join(cwd, SETTINGS.localFile)];
}

function settingsCandidates(ctx: DiscoveryContext): Array<[string, SettingsLayer]> {
  const home = claudeHome(ctx).path;
  const specs: Array<[string, SettingsLayer]> = [
    ...managedFiles(ctx).map((path): [string, SettingsLayer] => [path, "managed"]),
    [join(home, SETTINGS.userFile), "user"],
  ];
  specs.push([join(realOrResolved(ctx.cwd), SETTINGS.projectFile), "project"]);
  for (const path of localSettingsFiles(ctx)) specs.push([path, "local"]);
  return specs;
}

/** Every settings file Claude would read, present or not, and the managed drop-in folder whose listing selects some of them. */
export function settingsPaths(ctx: DiscoveryContext): string[] {
  return [
    join(managedDir(ctx), SETTINGS.managedDropIns),
    ...settingsCandidates(ctx).map(([path]) => path),
  ];
}

export function settingsFiles(ctx: DiscoveryContext): SettingsFile[] {
  return settingsCandidates(ctx).flatMap(([path, layer]) => readSettings(path, layer) ?? []);
}

export function resolvedBoolean(
  files: readonly SettingsFile[],
  key: string,
): { value: boolean; layer: SettingsLayer } | undefined {
  for (const layer of SETTINGS.precedence) {
    const values = files
      .filter((file) => file.layer === layer)
      .flatMap((file) =>
        typeof file.data?.[key] === "boolean" ? [file.data[key] as boolean] : [],
      );
    const last = values.at(-1);
    if (last !== undefined) return { value: last, layer };
  }
  return undefined;
}

export function mergedStrings(files: readonly SettingsFile[], key: string): string[] {
  return files.flatMap((file) => {
    const value = file.data?.[key];
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  });
}

export function settingsEnv(
  files: readonly SettingsFile[],
  layers: readonly SettingsLayer[],
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  for (const layer of SETTINGS.precedence) {
    if (!layers.includes(layer)) continue;
    const values = files
      .filter((file) => file.layer === layer)
      .flatMap((file) => {
        const value = asRecord(file.data?.[SETTINGS.envKey])?.[name];
        return typeof value === "string" ? [value] : [];
      });
    const last = values.at(-1);
    if (last !== undefined) return last || undefined;
  }
  return env[name] || undefined;
}
