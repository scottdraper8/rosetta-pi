import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as piModule from "@earendil-works/pi-coding-agent";
import type { DiscoveryContext } from "./harnesses/types.js";
import { parsers } from "./parse.js";
import { asRecord, readJson } from "./shared.js";

export function agentDir(): string {
  return piModule.getAgentDir();
}

export function discoveryContext(cwd: string): DiscoveryContext {
  return {
    cwd,
    homeDir: homedir(),
    env: { ...process.env },
    platform: process.platform,
    parse: parsers,
  };
}

interface TrustStore {
  get(cwd: string): boolean | null;
}

export function piTrustStore(): TrustStore {
  return new piModule.ProjectTrustStore(agentDir());
}

export function piModuleVersion(): string {
  return piModule.VERSION;
}

/** Pi's unified patch between two texts, as its edit tool reports one. */
export function piUnifiedPatch(
  path: string,
  before: string,
  after: string,
  contextLines?: number,
): string {
  return piModule.generateUnifiedPatch(path, before, after, contextLines);
}

export const PI_FLOOR = "1.11.0";

const versionParts = (version: string) =>
  (version.match(/^(\d+)\.(\d+)\.(\d+)/)?.slice(1) ?? []).map(Number);

export function supportsPi(version: string): boolean {
  const have = versionParts(version);
  const floor = versionParts(PI_FLOOR);
  if (have.length !== 3) return false;
  const i = floor.findIndex((part, n) => have[n] !== part);
  return i < 0 || (have[i] as number) > (floor[i] as number);
}

/** Pi's level-to-effort mapping for an Anthropic Messages model that forces adaptive thinking. */
export function piAnthropicEffort(model: unknown, level: string | undefined): string | undefined {
  const record = asRecord(model);
  if (
    record?.api !== "anthropic-messages" ||
    asRecord(record.compat)?.forceAdaptiveThinking !== true
  )
    return undefined;
  if (level === undefined || level === "off") return undefined;
  const mapped = asRecord(record.thinkingLevelMap)?.[level];
  if (typeof mapped === "string") return mapped;
  if (level === "minimal" || level === "low") return "low";
  return level === "medium" ? "medium" : "high";
}

export function resolvePiPath(raw: string, cwd: string): string {
  let path = raw;
  if (raw === "~") path = homedir();
  else if (raw.startsWith("~/") || (process.platform === "win32" && raw.startsWith("~\\")))
    path = join(homedir(), raw.slice(2));
  else if (/^file:\/\//.test(raw)) path = fileURLToPath(raw);
  return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

export function piProjectTrusted(ctx: ExtensionContext): boolean {
  try {
    return ctx.isProjectTrusted();
  } catch {
    return false;
  }
}

export function piCommandFiles(pi: ExtensionAPI): { skills: string[]; prompts: string[] } {
  const skills: string[] = [];
  const prompts: string[] = [];
  try {
    for (const command of pi.getCommands()) {
      const path = command.sourceInfo?.path;
      if (!path || !isAbsolute(path)) continue;
      if (command.source === "skill") skills.push(path);
      else if (command.source === "prompt") prompts.push(path);
    }
  } catch {}
  return { skills, prompts };
}

export interface PiMcpServer {
  name: string;
  enabled: boolean;
  source: string;
}

function isOverride(entry: Record<string, unknown>): boolean {
  return entry.command === undefined && entry.url === undefined && entry.type === undefined;
}

function readMcpFile(path: string): Record<string, Record<string, unknown>> {
  const servers = asRecord(asRecord(readJson(path))?.mcpServers);
  const entries: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(servers ?? {})) {
    const entry = asRecord(value);
    if (entry) entries[name] = entry;
  }
  return entries;
}

export function piMcpServers(
  pi: ExtensionAPI,
  cwd: string,
  projectTrusted: boolean,
): PiMcpServer[] {
  const servers = new Map<string, PiMcpServer>();
  const files = [join(agentDir(), "mcp.json")];
  if (projectTrusted) files.push(join(cwd, ".pi", "mcp.json"));
  for (const file of files) {
    for (const [name, entry] of Object.entries(readMcpFile(file))) {
      const enabled = entry.enabled !== false;
      if (!isOverride(entry)) servers.set(name, { name, enabled, source: file });
      else {
        const existing = servers.get(name);
        if (existing && typeof entry.enabled === "boolean") existing.enabled = enabled;
      }
    }
  }
  try {
    for (const server of pi.getMcpServers()) {
      if (servers.has(server.name)) continue;
      const enabled = asRecord(server.config)?.enabled !== false;
      servers.set(server.name, { name: server.name, enabled, source: server.extensionPath });
    }
  } catch {}
  return [...servers.values()];
}

function sanitize(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}

export function mcpToolOf(
  pi: ExtensionAPI,
  toolName: string,
  knownServers: readonly string[],
): { server: string; tool: string } | undefined {
  if (!toolName.startsWith("mcp__")) return undefined;
  try {
    const info = pi.getAllTools().find((tool) => tool.name === toolName);
    const namespace = info?.namespace;
    if (namespace?.name.startsWith("mcp__") && toolName.startsWith(`${namespace.name}__`)) {
      return {
        server: namespace.aliases?.[0] ?? namespace.name.slice(5),
        tool: toolName.slice(namespace.name.length + 2),
      };
    }
  } catch {}
  const candidates = [...knownServers].sort((a, b) => b.length - a.length);
  for (const server of candidates) {
    const prefix = `mcp__${sanitize(server)}__`;
    if (toolName.startsWith(prefix) && toolName.length > prefix.length)
      return { server, tool: toolName.slice(prefix.length) };
  }
  const rest = toolName.slice(5);
  const split = rest.indexOf("__");
  if (split <= 0 || split + 2 >= rest.length) return undefined;
  return { server: rest.slice(0, split), tool: rest.slice(split + 2) };
}
