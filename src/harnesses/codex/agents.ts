import { type Dirent, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { asRecord, errorMessage, realOrResolved } from "../../shared.js";
import type {
  AgentFile,
  AgentModel,
  AgentThinkingLevel,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  Scope,
} from "../types.js";
import {
  type ConfigLayer,
  configStack,
  diagnostic,
  enabledLayers,
  mergedConfig,
} from "./config.js";
import { AGENT_ROLE, AGENTS } from "./profile.js";

const SCOPE: Readonly<Record<ConfigLayer["kind"], Scope>> = {
  system: "managed",
  user: "user",
  project: "project",
};

class RoleError extends Error {}

class LoadError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.path = path;
  }
}

interface Role {
  description: string | undefined;
  configFile: string | undefined;
  nicknames: readonly string[] | undefined;
}

interface PlacedRole extends Role {
  layer: ConfigLayer;
}

interface RoleFile {
  name: string;
  description: string | undefined;
  nicknames: readonly string[] | undefined;
  instructions: string | undefined;
  data: Record<string, unknown>;
}

function optionalString(data: Record<string, unknown>, key: string, label: string) {
  const value = data[key];
  if (value === undefined || typeof value === "string") return value;
  throw new RoleError(`${label}.${key} must be a string`);
}

function description(label: string, value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (trimmed === "") throw new RoleError(`${label}.${AGENTS.descriptionKey} cannot be blank`);
  return trimmed;
}

function nicknames(label: string, value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  const field = `${label}.${AGENTS.nicknamesKey}`;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    throw new RoleError(`${field} must be an array of strings`);
  if (value.length === 0) throw new RoleError(`${field} must contain at least one name`);
  const names: string[] = [];
  for (const item of value as string[]) {
    const name = item.trim();
    if (!name) throw new RoleError(`${field} cannot contain blank names`);
    if (names.includes(name)) throw new RoleError(`${field} cannot contain duplicates`);
    if (!AGENTS.nickname.test(name))
      throw new RoleError(
        `${field} may only contain ASCII letters, digits, spaces, hyphens, and underscores`,
      );
    names.push(name);
  }
  return names;
}

function readRoleFile(path: string, ctx: DiscoveryContext, hint: string | undefined): RoleFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new RoleError(`agent role file at ${path} could not be read: ${errorMessage(error)}`);
  }
  const parsed = ctx.parse.toml(text);
  if (!parsed.ok)
    throw new RoleError(`failed to parse agent role file at ${path}: ${parsed.error}`);
  const data = parsed.value;
  const label = `agent role file ${path}`;
  const name = optionalString(data, AGENTS.nameKey, label)?.trim();
  const instructions = optionalString(data, AGENTS.instructionsKey, label);
  optionalString(data, AGENT_ROLE.modelKey, label);
  if (optionalString(data, AGENT_ROLE.effortKey, label) === "")
    throw new RoleError(`${label}.${AGENT_ROLE.effortKey} must not be empty`);
  const about = description(label, optionalString(data, AGENTS.descriptionKey, label));
  if (instructions !== undefined && !instructions.trim())
    throw new RoleError(`${label}.${AGENTS.instructionsKey} cannot be blank`);
  if (instructions === undefined && hint === undefined)
    throw new RoleError(`agent role file at ${path} must define \`${AGENTS.instructionsKey}\``);
  const roleName = name || hint;
  if (!roleName)
    throw new RoleError(`agent role file at ${path} must define a non-empty \`${AGENTS.nameKey}\``);
  return {
    name: roleName,
    description: about,
    nicknames: nicknames(label, data[AGENTS.nicknamesKey]),
    instructions,
    data,
  };
}

function expandPath(raw: string, base: string, homeDir: string): string {
  if (raw === "~") return homeDir;
  if (raw.startsWith("~/")) return join(homeDir, raw.slice(2));
  return resolve(base, raw);
}

interface Declared {
  key: string;
  description: string | undefined;
  configFile: string | undefined;
  nicknames: unknown;
}

function declaredRoles(layer: ConfigLayer, homeDir: string): Declared[] | undefined {
  const value = layer.config[AGENTS.table];
  if (value === undefined) return undefined;
  const table = asRecord(value);
  if (!table) throw new RoleError(`${AGENTS.table} must be a table`);
  const roles: Declared[] = [];
  const settings: readonly string[] = AGENTS.settingKeys;
  for (const key of Object.keys(table).sort()) {
    if (settings.includes(key)) continue;
    const role = asRecord(table[key]);
    const label = `${AGENTS.table}.${key}`;
    if (!role) throw new RoleError(`${label} must be a table`);
    const configFile = optionalString(role, AGENTS.configFileKey, label);
    roles.push({
      key,
      description: optionalString(role, AGENTS.descriptionKey, label),
      configFile:
        configFile === undefined ? undefined : expandPath(configFile, layer.folder, homeDir),
      nicknames: role[AGENTS.nicknamesKey],
    });
  }
  return roles;
}

function declaredRole(declared: Declared, ctx: DiscoveryContext): { name: string; role: Role } {
  const label = `${AGENTS.table}.${declared.key}`;
  const role: Role = {
    description: description(label, declared.description),
    configFile: declared.configFile,
    nicknames: nicknames(label, declared.nicknames),
  };
  if (role.configFile === undefined) return { name: declared.key, role };
  let isFile: boolean;
  try {
    isFile = statSync(role.configFile).isFile();
  } catch (error) {
    throw new RoleError(
      `${label}.${AGENTS.configFileKey} must point to an existing file at ${role.configFile}: ${errorMessage(error)}`,
    );
  }
  if (!isFile)
    throw new RoleError(
      `${label}.${AGENTS.configFileKey} must point to a file: ${role.configFile}`,
    );
  const file = readRoleFile(role.configFile, ctx, declared.key);
  return {
    name: file.name,
    role: {
      description: file.description ?? role.description,
      configFile: role.configFile,
      nicknames: file.nicknames ?? role.nicknames,
    },
  };
}

function comparePaths(a: string, b: string): number {
  const left = a.split(sep);
  const right = b.split(sep);
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = Buffer.compare(Buffer.from(left[index] ?? ""), Buffer.from(right[index] ?? ""));
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

function roleFiles(dir: string): string[] {
  const files: string[] = [];
  const pending = [dir];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const current = pending.pop() as string;
    const real = realOrResolved(current);
    if (visited.has(real)) continue;
    visited.add(real);
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new LoadError(
        current,
        `agent folder ${current} could not be read: ${errorMessage(error)}`,
      );
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      let directory = entry.isDirectory();
      let file = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const target = statSync(path);
          directory = target.isDirectory();
          file = target.isFile();
        } catch {
          continue;
        }
      }
      if (directory) pending.push(path);
      else if (file && extname(path) === AGENTS.extension) files.push(path);
    }
  }
  return files.sort(comparePaths);
}

function layerRoles(
  layer: ConfigLayer,
  ctx: DiscoveryContext,
  diagnostics: Diagnostic[],
): Map<string, Role> {
  const roles = new Map<string, Role>();
  const declaredFiles = new Set<string>();
  const add = (name: string, role: Role, path: string) => {
    if (roles.has(name)) {
      diagnostics.push(
        diagnostic(
          "invalid",
          path,
          name,
          `duplicate agent role name \`${name}\` declared in the same config layer; Codex keeps the first`,
        ),
      );
      return;
    }
    roles.set(name, role);
  };
  let declared: Declared[] | undefined;
  try {
    declared = declaredRoles(layer, ctx.homeDir);
  } catch (error) {
    diagnostics.push(diagnostic("invalid", layer.configPath, AGENTS.table, errorMessage(error)));
  }
  for (const entry of declared ?? []) {
    try {
      const { name, role } = declaredRole(entry, ctx);
      if (role.configFile !== undefined) declaredFiles.add(role.configFile);
      add(name, role, role.configFile ?? layer.configPath);
    } catch (error) {
      if (!(error instanceof RoleError)) throw error;
      diagnostics.push(diagnostic("invalid", layer.configPath, entry.key, error.message));
    }
  }
  const dir = join(layer.folder, AGENTS.dir);
  const found = new Map<string, Role>();
  for (const path of roleFiles(dir)) {
    if (declaredFiles.has(path)) continue;
    let file: RoleFile;
    try {
      file = readRoleFile(path, ctx, undefined);
    } catch (error) {
      if (!(error instanceof RoleError)) throw error;
      diagnostics.push(diagnostic("invalid", path, undefined, error.message));
      continue;
    }
    if (found.has(file.name)) {
      diagnostics.push(
        diagnostic(
          "invalid",
          path,
          file.name,
          `duplicate agent role name \`${file.name}\` discovered in ${dir}; Codex keeps the first`,
        ),
      );
      continue;
    }
    found.set(file.name, {
      description: file.description,
      configFile: path,
      nicknames: file.nicknames,
    });
  }
  for (const [name, role] of found) add(name, role, role.configFile ?? dir);
  return roles;
}

function loadRoles(
  ctx: DiscoveryContext,
  layers: readonly ConfigLayer[],
  diagnostics: Diagnostic[],
): Map<string, PlacedRole> {
  const roles = new Map<string, PlacedRole>();
  for (const layer of layers) {
    const found = layerRoles(layer, ctx, diagnostics);
    for (const name of [...found.keys()].sort()) {
      const role = found.get(name) as Role;
      const lower = roles.get(name);
      const merged: PlacedRole = {
        description: role.description ?? lower?.description,
        configFile: role.configFile ?? lower?.configFile,
        nicknames: role.nicknames ?? lower?.nicknames,
        layer,
      };
      if (merged.description === undefined) {
        diagnostics.push(
          diagnostic(
            "invalid",
            role.configFile ?? layer.configPath,
            name,
            `agent role \`${name}\` must define a description`,
          ),
        );
        continue;
      }
      roles.set(name, merged);
    }
  }
  return roles;
}

function agentsDisabled(config: Record<string, unknown>): boolean {
  const features = asRecord(config[AGENTS.featuresTable]);
  const v2 = features?.[AGENTS.v2Feature];
  const v2Enabled = v2 === true || asRecord(v2)?.[AGENTS.v2EnabledKey] === true;
  return !v2Enabled && asRecord(config[AGENTS.table])?.[AGENTS.enabledKey] === false;
}

function effortLevel(written: string): AgentThinkingLevel | undefined {
  return Object.hasOwn(AGENT_ROLE.efforts, written) ? AGENT_ROLE.efforts[written] : undefined;
}

function skillsDisabled(data: Record<string, unknown>): boolean {
  const skills = asRecord(data[AGENT_ROLE.skillsTable]);
  if (!skills) return false;
  const entries = skills[AGENT_ROLE.skillsConfigKey];
  const disabled = (value: unknown) => asRecord(value)?.[AGENT_ROLE.skillsEnabledKey] === false;
  return (
    (Array.isArray(entries) && entries.some(disabled)) ||
    disabled(skills[AGENT_ROLE.skillsBundledKey]) ||
    skills[AGENT_ROLE.skillsInstructionsKey] === false
  );
}

function agentFile(
  name: string,
  role: PlacedRole,
  ctx: DiscoveryContext,
  defaults: Record<string, unknown>,
  diagnostics: Diagnostic[],
): AgentFile[] {
  let file: RoleFile | undefined;
  if (role.configFile !== undefined) {
    if (lstatSync(role.configFile, { throwIfNoEntry: false })?.isSymbolicLink()) {
      diagnostics.push(
        diagnostic(
          "skipped",
          role.configFile,
          name,
          `Codex reads an agent role file without following a symlink, so agent \`${name}\` cannot be spawned`,
        ),
      );
      return [];
    }
    try {
      file = readRoleFile(role.configFile, ctx, name);
    } catch (error) {
      if (!(error instanceof RoleError)) throw error;
      diagnostics.push(diagnostic("invalid", role.configFile, name, error.message));
      return [];
    }
  }
  const data = file?.data ?? {};
  const unsupported: string[] = [];
  const modelId =
    (data[AGENT_ROLE.modelKey] as string | undefined) ??
    (typeof defaults[AGENT_ROLE.defaultModelKey] === "string"
      ? (defaults[AGENT_ROLE.defaultModelKey] as string)
      : undefined);
  const model: AgentModel | undefined =
    modelId === undefined
      ? undefined
      : { providers: AGENT_ROLE.providers, ids: [modelId], written: modelId };
  const effort =
    (data[AGENT_ROLE.effortKey] as string | undefined) ??
    (typeof defaults[AGENT_ROLE.defaultEffortKey] === "string"
      ? (defaults[AGENT_ROLE.defaultEffortKey] as string)
      : undefined);
  const thinkingLevel = effort === undefined ? undefined : effortLevel(effort);
  if (effort !== undefined && thinkingLevel === undefined)
    unsupported.push(`reasoning effort ${effort}`);
  for (const [key, phrase] of Object.entries(AGENT_ROLE.unsupported))
    if (data[key] !== undefined) unsupported.push(phrase);
  if (skillsDisabled(data)) unsupported.push("skill settings");
  if (role.nicknames !== undefined) unsupported.push("nickname candidates");
  const shellOff = asRecord(data[AGENT_ROLE.featuresTable])?.[AGENT_ROLE.shellFeature] === false;
  return [
    {
      harness: "codex",
      path: role.configFile ?? role.layer.configPath,
      scope: SCOPE[role.layer.kind],
      name,
      description: role.description ?? "",
      systemPrompt: file?.instructions ?? "",
      ...(shellOff ? { tools: AGENT_ROLE.toolsWithoutShell } : {}),
      ...(model ? { model } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      unsupported,
    },
  ];
}

export function codexAgents(ctx: DiscoveryContext): Discovery<AgentFile> {
  const stack = configStack(ctx);
  const diagnostics: Diagnostic[] = [];
  for (const layer of stack.layers)
    if (layer.disabledReason !== undefined) {
      const dir = join(layer.folder, AGENTS.dir);
      if (statSync(dir, { throwIfNoEntry: false })?.isDirectory())
        diagnostics.push(
          diagnostic(
            "untrusted",
            dir,
            undefined,
            `Codex loads agents from ${layer.folder} only when it trusts the project`,
          ),
        );
    }
  let roles: Map<string, PlacedRole>;
  try {
    roles = loadRoles(ctx, enabledLayers(stack), diagnostics);
  } catch (error) {
    if (!(error instanceof LoadError)) throw error;
    return {
      items: [],
      diagnostics: [
        ...diagnostics,
        diagnostic("invalid", error.path, undefined, `Codex would not start: ${error.message}`),
      ],
    };
  }
  const config = mergedConfig(stack);
  if (agentsDisabled(config)) {
    if (roles.size > 0)
      diagnostics.push(
        diagnostic(
          "disabled",
          undefined,
          `${AGENTS.table}.${AGENTS.enabledKey}`,
          `Codex turns subagents off with ${AGENTS.table}.${AGENTS.enabledKey} = false, so no Codex agent is loaded`,
        ),
      );
    return { items: [], diagnostics };
  }
  const defaults = asRecord(config[AGENTS.table]) ?? {};
  const items = [...roles.keys()]
    .sort()
    .flatMap((name) => agentFile(name, roles.get(name) as PlacedRole, ctx, defaults, diagnostics));
  return { items, diagnostics };
}
