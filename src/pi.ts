import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as piModule from "@earendil-works/pi-coding-agent";
import type { DiscoveryContext } from "./harnesses/types.js";
import { parsers } from "./parse.js";
import { asRecord, readJson } from "./shared.js";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

export function agentDir(): string {
  return piModule.getAgentDir();
}

export function discoveryContext(cwd: string, includeProject: boolean): DiscoveryContext {
  return {
    cwd,
    homeDir: homedir(),
    env: { ...process.env },
    platform: process.platform,
    includeProject,
    parse: parsers,
  };
}

interface TrustStore {
  get(cwd: string): boolean | null;
}

type TrustStoreConstructor = new (agentDir: string) => TrustStore;

/** Pi's saved project trust decisions; undefined when the host Pi does not export the store. */
export function piTrustStore(): TrustStore | undefined {
  const exported = (piModule as { ProjectTrustStore?: TrustStoreConstructor }).ProjectTrustStore;
  return typeof exported === "function" ? new exported(agentDir()) : undefined;
}

/** Resolves a tool path argument the way Pi's built-in tools do (`resolveToCwd`). */
export function resolvePiPath(raw: string, cwd: string): string {
  let path = raw.replace(UNICODE_SPACES, " ");
  if (path.startsWith("@")) path = path.slice(1);
  const home = homedir();
  if (path === "~") path = home;
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\")))
    path = join(home, path.slice(2));
  else if (/^file:\/\//.test(path)) path = fileURLToPath(path);
  return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

/** The project trust Pi itself applies to its own project files (`.pi/mcp.json`). */
export function piProjectTrusted(ctx: ExtensionContext): boolean {
  try {
    return ctx.isProjectTrusted();
  } catch {
    return false;
  }
}

/** Skill and prompt template files Pi has loaded, from its command list. */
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

/**
 * Servers Pi would connect: `<agentDir>/mcp.json`, then `<cwd>/.pi/mcp.json` when Pi trusts the
 * project (an entry without `command`, `url` or `type` only overrides a server defined earlier),
 * then servers other extensions registered.
 */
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

/**
 * Splits a Pi MCP tool name (`mcp__<server>__<tool>`, non-word characters replaced by `_`) into the
 * server and tool, preferring the tool's own namespace, then known server names (longest first).
 */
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
