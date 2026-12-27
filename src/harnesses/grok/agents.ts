import { readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { asRecord, isDirectory, isFile, realOrResolved } from "../../shared.js";
import type {
  AgentFile,
  AgentModel,
  AgentThinkingLevel,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  Scope,
} from "../types.js";
import { homePath, readToml, workspace } from "./paths.js";
import { AGENT_MODEL, AGENT_TOOLS, AGENTS, CONFIG, HOME, SUBAGENTS, TOOLS } from "./profile.js";
import { configRoots, fileKey } from "./resources.js";

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "grok", kind, path, subject, message };
}

interface Settings {
  enabled: boolean;
  disabledBy: string | undefined;
  toggle: Record<string, unknown>;
  models: Record<string, unknown>;
}

function settings(ctx: DiscoveryContext): Settings {
  const config = readToml(ctx.parse, join(homePath(ctx), CONFIG.file));
  const table = config.kind === "ok" ? asRecord(config.value[SUBAGENTS.table]) : undefined;
  const toggle = asRecord(table?.[SUBAGENTS.toggleTable]) ?? {};
  const models = asRecord(table?.[SUBAGENTS.modelsTable]) ?? {};
  const raw = ctx.env[SUBAGENTS.env]?.trim().toLowerCase();
  const fromEnv = (SUBAGENTS.envOn as readonly string[]).includes(raw ?? "")
    ? true
    : (SUBAGENTS.envOff as readonly string[]).includes(raw ?? "")
      ? false
      : undefined;
  if (fromEnv !== undefined)
    return {
      enabled: fromEnv,
      disabledBy: fromEnv ? undefined : SUBAGENTS.env,
      toggle,
      models,
    };
  const enabled = table?.[SUBAGENTS.enabledKey] !== false;
  return {
    enabled,
    disabledBy: enabled ? undefined : `[${SUBAGENTS.table}] ${SUBAGENTS.enabledKey} = false`,
    toggle,
    models,
  };
}

function agentFilesIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => extname(name) === AGENTS.extension)
      .sort()
      .map((name) => join(dir, name))
      .filter(isFile);
  } catch {
    return [];
  }
}

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function typeName(value: unknown): string {
  return Array.isArray(value) ? "list" : value === null ? "null" : typeof value;
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function toolList(value: unknown): string[] | string | undefined {
  if (!isSet(value)) return undefined;
  if (typeof value === "string")
    return (value.match(AGENT_TOOLS.tokenizer) ?? []).map((item) => item.trim()).filter(Boolean);
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value as string[];
  return `a comma-separated string or a list of strings, not ${typeName(value)}`;
}

function capability(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value in AGENT_TOOLS.capabilityModes) return value;
  return AGENT_TOOLS.capabilityAliases[value];
}

function mcpInheritanceValid(value: unknown): boolean {
  if (typeof value === "string")
    return (AGENTS.mcpInheritanceWords as readonly string[]).includes(value.toLowerCase());
  const record = asRecord(value);
  if (!record) return false;
  const keys = Object.keys(record);
  const [key] = keys;
  const list = key === undefined ? undefined : record[key];
  return (
    keys.length === 1 &&
    (AGENTS.mcpInheritanceLists as readonly string[]).includes(key as string) &&
    Array.isArray(list) &&
    list.every((item) => typeof item === "string")
  );
}

function problem(data: Record<string, unknown>): string | undefined {
  for (const key of [AGENTS.nameKey, AGENTS.descriptionKey])
    if (typeof data[key] !== "string") return `\`${key}\` is required and must be a string`;
  for (const [key, allowed] of Object.entries(AGENTS.enums)) {
    const value = data[key];
    if (isSet(value) && !(typeof value === "string" && allowed.includes(value)))
      return `\`${key}\` must be one of ${allowed.join(", ")}`;
  }
  const mode = data[AGENT_TOOLS.capabilityKey];
  if (isSet(mode) && capability(mode) === undefined)
    return `\`${AGENT_TOOLS.capabilityKey}\` must be one of ${Object.keys(AGENT_TOOLS.capabilityModes).join(", ")}`;
  for (const key of AGENTS.booleans)
    if (isSet(data[key]) && typeof data[key] !== "boolean")
      return `\`${key}\` must be true or false`;
  const turns = data[AGENTS.maxTurnsKey];
  if (isSet(turns) && !(Number.isInteger(turns) && (turns as number) > 0))
    return `\`${AGENTS.maxTurnsKey}\` must be a whole number greater than 0`;
  const hooks = data[AGENTS.hooksKey];
  if (isSet(hooks) && !asRecord(hooks)) return `\`${AGENTS.hooksKey}\` must be an object`;
  const inheritance = data[AGENTS.mcpInheritanceKey];
  if (isSet(inheritance) && !mcpInheritanceValid(inheritance))
    return `\`${AGENTS.mcpInheritanceKey}\` must be all, none, or one of named or except with a list`;
  const model = data[AGENT_MODEL.modelKey];
  if (isSet(model) && typeof model !== "string")
    return `\`${AGENT_MODEL.modelKey}\` must be a string`;
  for (const key of [AGENT_TOOLS.toolsKey, AGENT_TOOLS.deniedKey]) {
    const list = toolList(data[key]);
    if (typeof list === "string") return `\`${key}\` must be ${list}`;
  }
  return undefined;
}

function shortName(entry: string): string {
  return entry.startsWith(AGENT_TOOLS.namespace)
    ? entry.slice(AGENT_TOOLS.namespace.length)
    : entry;
}

function nativeTools(entry: string): readonly string[] | undefined {
  const name = shortName(entry);
  const pi = Object.entries(TOOLS.names)
    .filter(([, grok]) => grok === name)
    .map(([tool]) => tool);
  return pi.length ? pi : AGENT_TOOLS.hashline[name];
}

interface ToolResult {
  tools: string[] | undefined;
  unsupported: string[];
  unknown: string[];
}

function translateTools(
  allow: readonly string[],
  deny: readonly string[],
  mode: string | undefined,
): ToolResult {
  const all: readonly string[] = TOOLS.piBuiltins;
  const unsupported: string[] = [];
  const unknown: string[] = [];
  let chosen = new Set(all);
  let restricted = false;
  if (allow.length) {
    const picked = new Set<string>();
    for (const entry of allow) {
      if (AGENT_TOOLS.spawnDirective.test(entry)) {
        unsupported.push(`spawn rule ${entry}`);
        continue;
      }
      if (entry.startsWith(AGENT_TOOLS.mcpPrefix)) {
        unsupported.push(`tool ${entry}`);
        continue;
      }
      const tools = nativeTools(entry) ?? AGENT_TOOLS.vendor[entry];
      if (tools) {
        for (const tool of tools) picked.add(tool);
        continue;
      }
      if ((AGENT_TOOLS.withoutPi as readonly string[]).includes(shortName(entry)))
        unsupported.push(`tool ${entry}`);
      else unknown.push(entry);
    }
    if (!unknown.length) {
      chosen = picked;
      restricted = true;
    }
  }
  const allowed = mode === undefined ? all : (AGENT_TOOLS.capabilityModes[mode] ?? all);
  if (allowed.length < all.length) {
    chosen = new Set([...chosen].filter((tool) => allowed.includes(tool)));
    restricted = true;
  }
  for (const entry of deny) {
    if (AGENT_TOOLS.spawnDirective.test(entry)) {
      unsupported.push(`spawn rule ${entry}`);
      continue;
    }
    for (const tool of nativeTools(entry) ?? []) restricted = chosen.delete(tool) || restricted;
  }
  return {
    tools: restricted ? all.filter((tool) => chosen.has(tool)) : undefined,
    unsupported,
    unknown,
  };
}

function modelOf(written: unknown): string | undefined {
  if (typeof written !== "string") return undefined;
  const id = written.trim();
  return id && id.toLowerCase() !== AGENT_MODEL.inherit ? id : undefined;
}

function unsupportedSettings(data: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const [key, fallback] of Object.entries(AGENTS.defaults)) {
    const value = data[key];
    if (!isSet(value)) continue;
    const plain = typeof value === "string" ? value : undefined;
    if (plain !== undefined && plain.toLowerCase() === fallback.toLowerCase()) continue;
    found.push(plain === undefined ? key : `${key} ${plain}`);
  }
  for (const [key, phrase] of Object.entries(AGENTS.present))
    if (isSet(data[key])) found.push(phrase);
  for (const [key, phrase] of Object.entries(AGENTS.nonEmpty)) {
    const value = data[key];
    if (Array.isArray(value) ? value.length > 0 : isSet(value)) found.push(phrase);
  }
  for (const [key, phrase] of Object.entries(AGENTS.whenFalse))
    if (data[key] === false) found.push(phrase);
  return found;
}

interface Folder {
  dir: string;
  scope: Scope;
}

function folders(ctx: DiscoveryContext): Folder[] {
  const home = homePath(ctx);
  const legacy = join(ctx.homeDir, HOME.defaultDir);
  const homes = realOrResolved(home) === realOrResolved(legacy) ? [home] : [home, legacy];
  const project = configRoots(ctx, [AGENTS.projectDir], [])
    .filter((group) => group.scope === "project")
    .flatMap((group) => group.paths.map((dir) => ({ dir, scope: group.scope })));
  return [
    ...project,
    ...homes.map((dir) => ({ dir: join(dir, AGENTS.userDir), scope: "user" as const })),
    ...homes.map((dir) => ({ dir: join(dir, AGENTS.bundledDir), scope: "user" as const })),
  ];
}

function declined(ctx: DiscoveryContext): Diagnostic[] {
  return [...new Set([...workspace(ctx).rulesDirs, ctx.homeDir])].flatMap((dir) =>
    AGENTS.declined
      .map((name) => join(dir, name))
      .filter(isDirectory)
      .map((path) =>
        diagnostic(
          "unsupported",
          path,
          "agents",
          "Grok also reads Claude Code agents here; the Grok adapter leaves them to the Claude Code adapter",
        ),
      ),
  );
}

export function grokAgents(ctx: DiscoveryContext): Discovery<AgentFile> {
  const diagnostics = declined(ctx);
  const subagents = settings(ctx);
  if (!subagents.enabled) {
    diagnostics.push(
      diagnostic(
        "disabled",
        undefined,
        "agents",
        `Grok subagents are turned off by ${subagents.disabledBy}`,
      ),
    );
    return { items: [], diagnostics };
  }
  const items: AgentFile[] = [];
  const seen = new Map<string, string>();
  for (const { dir, scope } of folders(ctx)) {
    if (!isDirectory(dir)) continue;
    for (const path of agentFilesIn(dir)) {
      const file = basename(path);
      const text = readFile(path);
      const found = text === undefined ? undefined : ctx.parse.frontmatter(text.trimStart());
      if (!found?.data) {
        diagnostics.push(
          diagnostic("invalid", path, file, "Grok skips an agent file without YAML frontmatter"),
        );
        continue;
      }
      if (!found.data.ok) {
        diagnostics.push(
          diagnostic("invalid", path, file, `frontmatter does not parse: ${found.data.error}`),
        );
        continue;
      }
      const data = found.data.value;
      const wrong = problem(data);
      if (wrong) {
        diagnostics.push(diagnostic("invalid", path, file, `Grok skips this agent: ${wrong}`));
        continue;
      }
      const name = data[AGENTS.nameKey] as string;
      if (fileKey(join(dir, `${name}${AGENTS.extension}`)) !== fileKey(path)) {
        diagnostics.push(
          diagnostic(
            "skipped",
            path,
            name,
            `Grok runs an agent by opening ${name}${AGENTS.extension} in its folder, so this file cannot run`,
          ),
        );
        continue;
      }
      if (scope !== "project" && (AGENTS.builtinNames as readonly string[]).includes(name)) {
        diagnostics.push(
          diagnostic(
            "skipped",
            path,
            name,
            `Grok runs its built-in ${name} agent instead of a user agent with that name`,
          ),
        );
        continue;
      }
      const winner = seen.get(name);
      if (winner) {
        diagnostics.push(
          diagnostic("skipped", path, name, `Grok uses ${winner}, which has the same name`),
        );
        continue;
      }
      seen.set(name, path);
      if (subagents.toggle[name] === false) {
        diagnostics.push(
          diagnostic(
            "disabled",
            path,
            name,
            `[${SUBAGENTS.table}.${SUBAGENTS.toggleTable}] turns this agent off`,
          ),
        );
        continue;
      }
      const allow = toolList(data[AGENT_TOOLS.toolsKey]) as string[] | undefined;
      const deny = toolList(data[AGENT_TOOLS.deniedKey]) as string[] | undefined;
      const translated = translateTools(
        allow ?? [],
        deny ?? [],
        capability(data[AGENT_TOOLS.capabilityKey]),
      );
      if (translated.unknown.length)
        diagnostics.push(
          diagnostic(
            "skipped",
            path,
            name,
            `\`${AGENT_TOOLS.toolsKey}\` names ${translated.unknown.join(", ")}, which Grok does not know, so Grok keeps every tool`,
          ),
        );
      const ids = [modelOf(subagents.models[name]), modelOf(data[AGENT_MODEL.modelKey])].filter(
        (id): id is string => id !== undefined,
      );
      const model: AgentModel | undefined = ids.length
        ? { providers: AGENT_MODEL.providers, ids: [...new Set(ids)], written: ids.join(", then ") }
        : undefined;
      const effort = data[AGENT_MODEL.effortKey];
      const agent: AgentFile = {
        harness: "grok",
        path,
        scope,
        name,
        description: data[AGENTS.descriptionKey] as string,
        systemPrompt: found.body.trim(),
        unsupported: [...translated.unsupported, ...unsupportedSettings(data)],
      };
      if (translated.tools) agent.tools = translated.tools;
      if (model) agent.model = model;
      if (typeof effort === "string") agent.thinkingLevel = effort as AgentThinkingLevel;
      items.push(agent);
    }
  }
  return { items, diagnostics };
}
