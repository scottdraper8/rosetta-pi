import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type {
  AgentFile,
  AgentModel,
  AgentThinkingLevel,
  Diagnostic,
  Harness,
  Scope,
} from "./harnesses/types.js";
import { agentDir, discoveryContext, piProjectTrusted } from "./pi.js";
import { displayPath, errorMessage } from "./shared.js";
import { readTrust } from "./trust.js";

export const SUBAGENTURA = {
  claims: ["PI-43", "PI-44", "PI-45", "PI-46"],
  event: "pi-subagentura:runtime-agent-register:v1",
  version: 1,
  identifier: /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/,
  model: /^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,255}$/,
  controlCharacters: [
    [0x00, 0x1f],
    [0x7f, 0x9f],
  ],
  descriptionMax: 1024,
  promptMaxBytes: 64 * 1024,
  toolsMax: 128,
  thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  profileDir: "agents",
  projectProfileDir: [".pi", "agents"],
  projectSwitch: "PI_SUBAGENTURA_PROJECT_AGENTS",
} as const;

const SCOPE_RANK: Record<Scope, number> = { managed: 0, project: 1, user: 2 };

export interface KnownModel {
  provider: string;
  id: string;
  /** Whether Pi has credentials for the model's provider. */
  available: boolean;
}

interface Definition {
  description: string;
  systemPrompt: string;
  tools?: string[];
  model?: string;
  thinkingLevel?: AgentThinkingLevel;
}

export type AgentStatus =
  | { kind: "registered" }
  | { kind: "not-loaded" }
  | { kind: "rejected"; error: string }
  | { kind: "invalid"; reason: string }
  | { kind: "clash"; profile: string };

export interface AgentEntry {
  agent: AgentFile;
  status: AgentStatus;
  model: string | undefined;
  droppedModel: string | undefined;
  notes: string[];
}

export interface AgentReport {
  entries: AgentEntry[];
  withheld: AgentFile[];
  duplicates: Array<{ agent: AgentFile; winner: AgentFile }>;
  diagnostics: Diagnostic[];
  notLoaded: boolean;
}

export interface AgentsState {
  refresh(ctx: ExtensionContext): void;
  withheld(ctx: ExtensionContext): string[];
  lines(): string[];
  diagnostics(): Diagnostic[];
}

interface Discovered {
  agents: Array<{ agent: AgentFile; registry: number; order: number }>;
  diagnostics: Diagnostic[];
}

function discoverAgents(harnesses: readonly Harness[], cwd: string): Discovered {
  const found: Discovered = { agents: [], diagnostics: [] };
  const ctx = discoveryContext(cwd);
  for (const [registry, harness] of harnesses.entries()) {
    try {
      const result = harness.agents(ctx);
      found.diagnostics.push(...result.diagnostics);
      for (const [order, agent] of result.items.entries())
        found.agents.push({ agent, registry, order });
    } catch (error) {
      found.diagnostics.push({
        harness: harness.id,
        kind: "invalid",
        path: undefined,
        subject: undefined,
        message: `agent discovery failed: ${errorMessage(error)}`,
      });
    }
  }
  return found;
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (SUBAGENTURA.controlCharacters.some(([low, high]) => code >= low && code <= high))
      return true;
  }
  return false;
}

export function resolveAgentModel(
  model: AgentModel,
  known: readonly KnownModel[],
): { value: string } | { problem: string } {
  const usable = (provider: string, id: string) => SUBAGENTURA.model.test(`${provider}/${id}`);
  const pick = (pool: readonly KnownModel[]) => {
    for (const id of model.ids)
      if (pool.some((item) => item.provider === model.provider && item.id === id))
        if (usable(model.provider, id)) return { value: `${model.provider}/${id}` };
    for (const id of model.ids) {
      const matches = pool.filter((item) => item.id === id);
      const [only] = matches;
      if (matches.length === 1 && only && usable(only.provider, id))
        return { value: `${only.provider}/${id}` };
    }
    return undefined;
  };
  const found = pick(known.filter((item) => item.available)) ?? pick(known);
  if (found) return found;
  const tried = model.ids.length ? model.ids.join(", ") : "no candidate id";
  return { problem: `Pi knows no single model for ${model.provider} ${tried}` };
}

function definitionOf(
  agent: AgentFile,
  known: readonly KnownModel[],
): { definition: Definition; model?: string; droppedModel?: string; notes: string[] } | string {
  if (!SUBAGENTURA.identifier.test(agent.name))
    return "the name has characters pi-subagentura does not accept";
  const notes: string[] = [];
  let description = agent.description.replace(/\s+/g, " ").trim();
  if (!description) return "it has no description";
  if (hasControlCharacter(description)) return "its description has control characters";
  if (description.length > SUBAGENTURA.descriptionMax) {
    description = `${description.slice(0, SUBAGENTURA.descriptionMax - 1)}…`;
    notes.push(`description shortened to ${SUBAGENTURA.descriptionMax} characters`);
  }
  const systemPrompt = agent.systemPrompt.trim();
  if (!systemPrompt) return "its prompt is empty";
  if (systemPrompt.includes("\0")) return "its prompt has a NUL character";
  if (Buffer.byteLength(systemPrompt) > SUBAGENTURA.promptMaxBytes)
    return `its prompt is larger than ${SUBAGENTURA.promptMaxBytes / 1024} KiB`;
  const definition: Definition = { description, systemPrompt };
  if (agent.tools !== undefined) {
    if (agent.tools.length > SUBAGENTURA.toolsMax)
      return `it lists more than ${SUBAGENTURA.toolsMax} tools`;
    const tools = agent.tools.filter((tool) => SUBAGENTURA.identifier.test(tool));
    const refused = agent.tools.filter((tool) => !SUBAGENTURA.identifier.test(tool));
    if (refused.length) notes.push(`tools pi-subagentura does not accept: ${refused.join(", ")}`);
    definition.tools = tools;
  }
  if (agent.thinkingLevel !== undefined) {
    if ((SUBAGENTURA.thinkingLevels as readonly string[]).includes(agent.thinkingLevel))
      definition.thinkingLevel = agent.thinkingLevel;
    else notes.push(`thinking level ${agent.thinkingLevel} dropped`);
  }
  if (agent.model === undefined) return { definition, notes };
  const resolved = resolveAgentModel(agent.model, known);
  if ("value" in resolved) {
    definition.model = resolved.value;
    return { definition, model: resolved.value, notes };
  }
  return { definition, droppedModel: `${agent.model.written} (${resolved.problem})`, notes };
}

function profileClash(ctx: ExtensionContext, name: string): string | undefined {
  const dirs = [join(agentDir(), SUBAGENTURA.profileDir)];
  if (
    process.env[SUBAGENTURA.projectSwitch] === "1" &&
    isAbsolute(ctx.cwd) &&
    piProjectTrusted(ctx)
  )
    dirs.unshift(join(ctx.cwd, ...SUBAGENTURA.projectProfileDir));
  for (const dir of dirs) {
    const path = join(dir, `${name}.md`);
    try {
      if (lstatSync(path, { throwIfNoEntry: false })) return path;
    } catch {}
  }
  return undefined;
}

function knownModels(ctx: ExtensionContext): KnownModel[] {
  try {
    const registry = ctx.modelRegistry;
    return registry.getAll().map((model) => ({
      provider: model.provider,
      id: model.id,
      available: registry.hasConfiguredAuth(model),
    }));
  } catch {
    return [];
  }
}

function label(harnesses: readonly Harness[], agent: AgentFile): string {
  return harnesses.find((harness) => harness.id === agent.harness)?.label ?? agent.harness;
}

function where(harnesses: readonly Harness[], agent: AgentFile): string {
  return `${label(harnesses, agent)}, ${agent.scope}, ${displayPath(agent.path)}`;
}

export function registerAgents(pi: ExtensionAPI, harnesses: readonly Harness[]): AgentsState {
  let registrations: Array<{ dispose(): void }> = [];
  let report: AgentReport | undefined;

  const dispose = () => {
    for (const registration of registrations)
      try {
        registration.dispose();
      } catch {}
    registrations = [];
  };

  const emit = (name: string, definition: Definition): AgentStatus => {
    const request: { version: number; name: string; definition: Definition; result?: unknown } = {
      version: SUBAGENTURA.version,
      name,
      definition,
    };
    try {
      pi.events.emit(SUBAGENTURA.event, request);
    } catch (error) {
      return { kind: "rejected", error: errorMessage(error) };
    }
    const result = request.result as
      | { ok: true; registration: { dispose(): void } }
      | { ok: false; error: unknown }
      | undefined;
    if (result === undefined) return { kind: "not-loaded" };
    if (result.ok && typeof result.registration?.dispose === "function") {
      registrations.push(result.registration);
      return { kind: "registered" };
    }
    return { kind: "rejected", error: result.ok ? "no registration" : errorMessage(result.error) };
  };

  const refresh = (ctx: ExtensionContext) => {
    dispose();
    const trusted = readTrust(ctx.cwd).state === "trusted";
    const found = discoverAgents(harnesses, ctx.cwd);
    const next: AgentReport = {
      entries: [],
      withheld: [],
      duplicates: [],
      diagnostics: found.diagnostics,
      notLoaded: false,
    };
    const ordered = [...found.agents].sort(
      (a, b) =>
        SCOPE_RANK[a.agent.scope] - SCOPE_RANK[b.agent.scope] ||
        a.registry - b.registry ||
        a.order - b.order,
    );
    const winners = new Map<string, AgentFile>();
    const known = knownModels(ctx);
    for (const { agent } of ordered) {
      if (agent.scope === "project" && !trusted) {
        next.withheld.push(agent);
        continue;
      }
      const winner = winners.get(agent.name);
      if (winner) {
        next.duplicates.push({ agent, winner });
        continue;
      }
      winners.set(agent.name, agent);
      const built = definitionOf(agent, known);
      if (typeof built === "string") {
        next.entries.push({
          agent,
          status: { kind: "invalid", reason: built },
          model: undefined,
          droppedModel: undefined,
          notes: [],
        });
        continue;
      }
      const clash = profileClash(ctx, agent.name);
      const status: AgentStatus = clash
        ? { kind: "clash", profile: clash }
        : emit(agent.name, built.definition);
      if (status.kind === "not-loaded") next.notLoaded = true;
      next.entries.push({
        agent,
        status,
        model: built.model,
        droppedModel: built.droppedModel,
        notes: built.notes,
      });
    }
    report = next;
  };

  pi.on("session_start", (_event, ctx) => {
    refresh(ctx);
  });

  pi.on("session_shutdown", () => {
    dispose();
  });

  const statusText = (status: AgentStatus): string => {
    switch (status.kind) {
      case "registered":
        return "registered";
      case "not-loaded":
        return "not registered";
      case "rejected":
        return `not registered: pi-subagentura refused it: ${status.error}`;
      case "invalid":
        return `not registered: ${status.reason}`;
      case "clash":
        return `not registered: the pi-subagentura profile ${displayPath(status.profile)} has the same name`;
    }
  };

  return {
    refresh,
    withheld(ctx) {
      return discoverAgents(harnesses, ctx.cwd)
        .agents.filter(({ agent }) => agent.scope === "project")
        .map(({ agent }) => `${agent.harness} agent ${agent.name}: ${displayPath(agent.path)}`);
    },
    diagnostics: () => report?.diagnostics ?? [],
    lines() {
      const lines = ["**Agents**"];
      if (!report || report.entries.length + report.withheld.length === 0) lines.push("- none");
      for (const entry of report?.entries ?? []) {
        const parts = [statusText(entry.status)];
        if (entry.model) parts.push(`model ${entry.model}`);
        if (entry.droppedModel) parts.push(`model dropped: ${entry.droppedModel}`);
        const level = entry.agent.thinkingLevel;
        if (level && (SUBAGENTURA.thinkingLevels as readonly string[]).includes(level))
          parts.push(`thinking ${level}`);
        if (entry.agent.tools) parts.push(`tools ${entry.agent.tools.join(", ") || "none"}`);
        parts.push(...entry.notes);
        if (entry.agent.unsupported.length)
          parts.push(`not applied: ${entry.agent.unsupported.join(", ")}`);
        lines.push(`- ${entry.agent.name} (${where(harnesses, entry.agent)}): ${parts.join("; ")}`);
      }
      for (const agent of report?.withheld ?? [])
        lines.push(
          `- ${agent.name} (${where(harnesses, agent)}) (not loaded until the project is trusted)`,
        );
      if (report?.duplicates.length)
        lines.push(
          "",
          "Agents left out as duplicates:",
          ...report.duplicates.map(
            ({ agent, winner }) =>
              `- ${agent.name} (${where(harnesses, agent)}) (same name as ${displayPath(winner.path)})`,
          ),
        );
      if (report?.notLoaded)
        lines.push("", "pi-subagentura is not loaded, so no agents were registered.");
      return lines;
    },
  };
}
