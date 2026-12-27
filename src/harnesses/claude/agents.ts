import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { asRecord, realOrResolved } from "../../shared.js";
import { fmString, fmStringList, readFrontmatter } from "../common/frontmatter.js";
import type {
  AgentFile,
  AgentModel,
  AgentThinkingLevel,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  Scope,
} from "../types.js";
import { parseRule } from "./condition.js";
import {
  AGENT_DENY,
  AGENT_EFFORT,
  AGENT_MODELS,
  AGENT_SETTINGS,
  AGENT_TOOLS,
  AGENTS,
  DECLINED,
} from "./profile.js";
import { projectDirs, readText } from "./resources.js";
import {
  claudeHome,
  managedDir,
  type SettingsFile,
  settingsEnv,
  settingsFiles,
} from "./settings.js";

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "claude", kind, path, subject, message };
}

export function agentRoots(ctx: DiscoveryContext): Array<{ scope: Scope; path: string }> {
  const user = join(claudeHome(ctx).path, AGENTS.userDir);
  const userReal = realOrResolved(user);
  const roots: Array<{ scope: Scope; path: string }> = [
    { scope: "managed", path: join(managedDir(ctx), AGENTS.projectDir) },
  ];
  for (const dir of projectDirs(ctx.cwd)) {
    const path = join(dir, AGENTS.projectDir);
    if (realOrResolved(path) !== userReal) roots.push({ scope: "project", path });
  }
  roots.push({ scope: "user", path: user });
  return roots;
}

function agentFiles(dir: string, visited = new Set<string>()): string[] {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return [];
  }
  if (visited.has(real)) return [];
  visited.add(real);
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isDirectory()) files.push(...agentFiles(path, visited));
    else if (stats.isFile() && name.endsWith(AGENTS.extension)) files.push(path);
  }
  return files;
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function toolName(entry: string): string {
  const at = entry.indexOf(AGENT_TOOLS.specifier);
  return (at < 0 ? entry : entry.slice(0, at)).trim();
}

function unsupportedTool(name: string): string {
  if ((AGENT_TOOLS.agentTools as readonly string[]).includes(name)) return AGENT_SETTINGS.agentTool;
  if (name.startsWith(AGENT_TOOLS.mcpPrefix)) return AGENT_SETTINGS.mcpTools;
  return `${name} tool`;
}

export function agentTools(
  allowed: readonly string[] | undefined,
  denied: readonly string[] | undefined,
): { tools: string[] | undefined; unsupported: string[] } {
  const unsupported: string[] = [];
  const deniedPi = new Set(
    (denied ?? []).flatMap((entry) => own(AGENT_TOOLS.piTools, toolName(entry)) ?? []),
  );
  if (allowed === undefined) {
    const deniesMcp = (denied ?? []).some((entry) => entry.startsWith(AGENT_TOOLS.mcpPrefix));
    if (deniedPi.size === 0 && !deniesMcp) return { tools: undefined, unsupported };
    if (deniesMcp) unsupported.push(AGENT_SETTINGS.mcpTools);
    return {
      tools: AGENT_TOOLS.inherited.filter((tool) => !deniedPi.has(tool)),
      unsupported,
    };
  }
  const tools: string[] = [];
  for (const entry of allowed) {
    const name = toolName(entry);
    const mapped = own(AGENT_TOOLS.piTools, name);
    if (!mapped) {
      const phrase = unsupportedTool(name);
      if (!unsupported.includes(phrase)) unsupported.push(phrase);
      continue;
    }
    for (const tool of mapped) if (!deniedPi.has(tool) && !tools.includes(tool)) tools.push(tool);
  }
  return { tools, unsupported };
}

function modelFor(written: string, files: readonly SettingsFile[], ctx: DiscoveryContext) {
  const alias = own(AGENT_MODELS.aliases, written);
  if (!alias) return { providers: AGENT_MODELS.providers, ids: [written], written };
  const pinned = settingsEnv(files, AGENTS.envLayers, ctx.env, alias.env);
  const model: AgentModel = {
    providers: AGENT_MODELS.providers,
    ids: pinned ? [pinned] : [],
    family: { name: written, pattern: alias.family },
    followParent: true,
    written,
  };
  return model;
}

export function agentModel(
  field: string | undefined,
  files: readonly SettingsFile[],
  ctx: DiscoveryContext,
): AgentModel | undefined {
  const env = (name: string) => settingsEnv(files, AGENTS.envLayers, ctx.env, name);
  const fallback = env(AGENT_MODELS.defaultEnv);
  const chosen =
    env(AGENT_MODELS.forceEnv) === AGENT_MODELS.forceOn
      ? (fallback ?? AGENT_MODELS.inherit)
      : (field ?? fallback);
  if (chosen === undefined || chosen === AGENT_MODELS.inherit) return undefined;
  return modelFor(chosen, files, ctx);
}

export function agentEffort(
  field: string | undefined,
  files: readonly SettingsFile[],
  ctx: DiscoveryContext,
): AgentThinkingLevel | undefined {
  const level = (value: string | undefined) =>
    value === undefined ? undefined : own(AGENT_EFFORT.levels, value);
  const env = (name: string) => level(settingsEnv(files, AGENTS.envLayers, ctx.env, name));
  return env(AGENT_EFFORT.overrideEnv) ?? level(field) ?? env(AGENT_EFFORT.defaultEnv);
}

function deniedAgents(files: readonly SettingsFile[]): { all: boolean; names: Set<string> } {
  const names = new Set<string>();
  let all = false;
  for (const file of files) {
    const list = asRecord(file.data?.[AGENT_DENY.permissionsKey])?.[AGENT_DENY.denyKey];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== "string") continue;
      const rule = parseRule(item);
      if (!rule || !(AGENT_DENY.tools as readonly string[]).includes(rule.tool)) continue;
      if (rule.pattern === undefined) all = true;
      else names.add(rule.pattern.trim());
    }
  }
  return { all, names };
}

function nameProblem(name: string): string | undefined {
  if (name.startsWith(AGENTS.namePrefixRefused))
    return `the name starts with "${AGENTS.namePrefixRefused}"`;
  if (name.includes(AGENTS.nameCharacterRefused))
    return `the name contains "${AGENTS.nameCharacterRefused}"`;
  if (name.length > AGENTS.nameMax) return `the name is longer than ${AGENTS.nameMax} characters`;
  return undefined;
}

function unsupportedSettings(data: Record<string, unknown>): string[] {
  return Object.entries(AGENT_SETTINGS.unsupported).flatMap(([key, phrase]) => {
    const value = data[key];
    if (value === undefined || value === null || value === false) return [];
    if (Array.isArray(value) && value.length === 0) return [];
    return [phrase];
  });
}

function stringList(data: Record<string, unknown>, key: string): string[] | undefined {
  const value = fmStringList(data, key, AGENT_TOOLS.split);
  return value.kind === "ok" ? value.value : undefined;
}

export function claudeAgents(ctx: DiscoveryContext): Discovery<AgentFile> {
  const files = settingsFiles(ctx);
  const denied = deniedAgents(files);
  const items: AgentFile[] = [];
  const diagnostics: Diagnostic[] = [
    diagnostic("unsupported", undefined, "plugins", DECLINED.pluginAgents),
  ];
  const seen = new Set<string>();
  for (const root of agentRoots(ctx)) {
    const real = realOrResolved(root.path);
    if (seen.has(real)) continue;
    seen.add(real);
    for (const path of agentFiles(root.path)) {
      const front = readFrontmatter(ctx.parse, readText(path) ?? "");
      if (front.error) {
        diagnostics.push(
          diagnostic("invalid", path, undefined, `frontmatter does not parse: ${front.error}`),
        );
        continue;
      }
      const data = front.data;
      if (!data) continue;
      const name = fmString(data, AGENTS.nameKey);
      if (name.kind === "absent") continue;
      if (name.kind !== "ok") {
        diagnostics.push(diagnostic("invalid", path, undefined, "name is not a string"));
        continue;
      }
      const problem = nameProblem(name.value);
      if (problem) {
        diagnostics.push(diagnostic("invalid", path, name.value, `${problem}, so it is skipped`));
        continue;
      }
      const description = fmString(data, AGENTS.descriptionKey);
      if (description.kind !== "ok" || !description.value.trim()) {
        diagnostics.push(
          diagnostic("invalid", path, name.value, "no description, so it is skipped"),
        );
        continue;
      }
      if (denied.all || denied.names.has(name.value)) {
        diagnostics.push(
          diagnostic(
            "disabled",
            path,
            name.value,
            "a permissions.deny rule in Claude's settings blocks it",
          ),
        );
        continue;
      }
      const tools = agentTools(
        stringList(data, AGENT_TOOLS.toolsKey),
        stringList(data, AGENT_TOOLS.deniedKey),
      );
      const model = fmString(data, AGENT_MODELS.key);
      const effort = fmString(data, AGENT_EFFORT.key);
      const unsupported = [...tools.unsupported, ...unsupportedSettings(data)];
      if (effort.kind === "ok" && own(AGENT_EFFORT.levels, effort.value) === undefined)
        unsupported.push(`effort ${effort.value}`);
      const agent: AgentFile = {
        harness: "claude",
        path,
        scope: root.scope,
        name: name.value,
        description: description.value,
        systemPrompt: front.body,
        unsupported,
      };
      if (tools.tools !== undefined) agent.tools = tools.tools;
      const resolved = agentModel(model.kind === "ok" ? model.value : undefined, files, ctx);
      if (resolved) agent.model = resolved;
      const level = agentEffort(effort.kind === "ok" ? effort.value : undefined, files, ctx);
      if (level) agent.thinkingLevel = level;
      items.push(agent);
    }
  }
  return { items, diagnostics };
}
