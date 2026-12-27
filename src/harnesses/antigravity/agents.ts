import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isDirectory, isFile, readText, realOrResolved } from "../../shared.js";
import type {
  AgentFile,
  AgentModel,
  Diagnostic,
  Discovery,
  DiscoveryContext,
  Scope,
} from "../types.js";
import { antigravityHome, personalAgentsDir, projectLevels, workingDir } from "./paths.js";
import { AGENT_MODEL, AGENT_TOOLS, AGENTS, CUSTOMIZATION } from "./profile.js";
import { parseYamlBlock } from "./resources.js";

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "antigravity", kind, path, subject, message };
}

function agentDirs(ctx: DiscoveryContext): Array<{ scope: Scope; path: string }> {
  const personal = personalAgentsDir(ctx);
  return [
    ...(personal === undefined ? [] : [join(personal, AGENTS.projectDir)]).map((path) => ({
      scope: "project" as const,
      path,
    })),
    ...projectLevels(workingDir(ctx))
      .reverse()
      .flatMap((dir) => CUSTOMIZATION.dirs.map((name) => join(dir, name, AGENTS.projectDir)))
      .map((path) => ({ scope: "project" as const, path })),
    { scope: "user", path: join(antigravityHome(ctx).path, AGENTS.userDir) },
  ];
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function frontmatter(
  ctx: DiscoveryContext,
  text: string,
): { data: Record<string, unknown>; body: string } | string {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { data: {}, body: text };
  const data = parseYamlBlock(ctx, match[1] ?? "");
  if (typeof data === "string") return `its frontmatter does not parse: ${data}`;
  return { data, body: text.slice(match[0].length) };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function agentTools(
  listed: unknown,
  excludeDefaults: boolean,
): { tools: string[] | undefined; unsupported: string[] } | string {
  if (listed === undefined || listed === null)
    return { tools: excludeDefaults ? [] : undefined, unsupported: [] };
  if (!Array.isArray(listed) || !listed.every((item) => typeof item === "string"))
    return `its ${AGENTS.toolsKey} is not a list of names`;
  const tools: string[] = [];
  const unsupported: string[] = [];
  for (const name of listed) {
    const mapped = AGENT_TOOLS.piTools[name];
    if (mapped) {
      if (!tools.includes(mapped)) tools.push(mapped);
      continue;
    }
    const phrase = name.startsWith(AGENT_TOOLS.mcpPrefix) ? AGENT_TOOLS.mcpPhrase : `${name} tool`;
    if (!unsupported.includes(phrase)) unsupported.push(phrase);
  }
  return { tools: excludeDefaults ? tools : undefined, unsupported };
}

export function agentModel(value: unknown): AgentModel | undefined | string {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return `its ${AGENTS.modelKey} is not a tier name`;
  const tier = value.trim().toLowerCase();
  if (tier === "" || tier === AGENT_MODEL.inherit) return undefined;
  const pattern = Object.hasOwn(AGENT_MODEL.tiers, tier) ? AGENT_MODEL.tiers[tier] : undefined;
  if (!pattern) return `its ${AGENTS.modelKey} ${value} is not an Antigravity model tier`;
  return {
    providers: AGENT_MODEL.providers,
    ids: [],
    family: { name: tier, pattern },
    written: value,
  };
}

function readAgent(
  ctx: DiscoveryContext,
  path: string,
  scope: Scope,
): { agent: AgentFile } | { kind: Diagnostic["kind"]; subject: string; message: string } {
  const found = frontmatter(ctx, readText(path) ?? "");
  if (typeof found === "string") return { kind: "invalid", subject: path, message: found };
  const { data, body } = found;
  const name = text(data[AGENTS.nameKey]);
  const description = text(data[AGENTS.descriptionKey]);
  if (!name || !description)
    return {
      kind: "invalid",
      subject: name ?? path,
      message: `the frontmatter needs a ${AGENTS.nameKey} and a ${AGENTS.descriptionKey}`,
    };
  if (data[AGENTS.disabledKey] === true)
    return { kind: "disabled", subject: name, message: `${AGENTS.disabledKey} is true` };
  if (data[AGENTS.subagentKey] === false)
    return {
      kind: "disabled",
      subject: name,
      message: `${AGENTS.subagentKey} is false, so Antigravity does not invoke it as a subagent`,
    };
  const policy = data[AGENTS.policyKey];
  if (
    policy !== undefined &&
    policy !== null &&
    !(AGENTS.policies as readonly unknown[]).includes(
      typeof policy === "string" ? policy.trim().toLowerCase() : policy,
    )
  )
    return {
      kind: "invalid",
      subject: name,
      message: `its ${AGENTS.policyKey} is not one of ${AGENTS.policies.join(", ")}`,
    };
  const model = agentModel(data[AGENTS.modelKey]);
  if (typeof model === "string") return { kind: "invalid", subject: name, message: model };
  const tools = agentTools(data[AGENTS.toolsKey], data[AGENTS.excludeDefaultsKey] === true);
  if (typeof tools === "string") return { kind: "invalid", subject: name, message: tools };
  const unsupported = [
    ...tools.unsupported,
    ...AGENTS.unsupportedKeys.filter((key) => {
      const value = data[key];
      return value !== undefined && value !== null && value !== false;
    }),
  ];
  return {
    agent: {
      harness: "antigravity",
      path,
      scope,
      name,
      description,
      systemPrompt: body.trim(),
      ...(tools.tools === undefined ? {} : { tools: tools.tools }),
      ...(model === undefined ? {} : { model }),
      unsupported,
    },
  };
}

export function antigravityAgents(ctx: DiscoveryContext): Discovery<AgentFile> {
  const items: AgentFile[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const dir of agentDirs(ctx)) {
    if (!isDirectory(dir.path)) continue;
    const real = realOrResolved(dir.path);
    if (seen.has(real)) continue;
    seen.add(real);
    for (const entry of entries(dir.path)) {
      const entryPath = join(dir.path, entry);
      let path: string | undefined;
      if (isDirectory(entryPath)) {
        if (isFile(join(entryPath, AGENTS.folderFile))) path = join(entryPath, AGENTS.folderFile);
        else if (isFile(join(entryPath, AGENTS.jsonFile)))
          diagnostics.push(
            diagnostic("unsupported", join(entryPath, AGENTS.jsonFile), entry, AGENTS.jsonMessage),
          );
      } else if (entry.endsWith(AGENTS.extension) && isFile(entryPath)) path = entryPath;
      if (path === undefined) continue;
      const read = readAgent(ctx, path, dir.scope);
      if ("agent" in read) items.push(read.agent);
      else diagnostics.push(diagnostic(read.kind, path, read.subject, read.message));
    }
  }
  return { items, diagnostics };
}
