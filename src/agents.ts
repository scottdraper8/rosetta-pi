import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type {
  AgentFile,
  AgentThinkingLevel,
  Diagnostic,
  Harness,
  Scope,
} from "./harnesses/types.js";
import { agentKey, type ImportItem, readSelection } from "./imports.js";
import { type KnownModel, type ParentModel, resolveModel } from "./models.js";
import { agentDir, discoveryContext, piProjectTrusted } from "./pi.js";
import { displayPath, errorMessage } from "./shared.js";
import { readTrust } from "./trust.js";

export const SUBAGENTURA = {
  claims: ["PI-43", "PI-44", "PI-45", "PI-46", "PI-49", "PI-50"],
  event: "pi-subagentura:runtime-agent-register:v1",
  version: 1,
  model: /^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,255}$/,
  descriptionMax: 1024,
  profileDir: "agents",
  projectProfileDir: [".pi", "agents"],
  projectSwitch: "PI_SUBAGENTURA_PROJECT_AGENTS",
} as const;

export const AGENT_LIST = {
  claims: ["PI-49", "CC-67", "CX-42", "GK-43", "AG-61"],
  section: "rosetta-agents",
  heading:
    "Named subagents are available through pi-subagentura. To delegate to one, pass its name as `agent` to a pi-subagentura subagent tool. Choose an agent by its description:",
} as const;

const SCOPE_RANK: Record<Scope, number> = { managed: 0, project: 1, user: 2 };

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
  | { kind: "clash"; profile: string };

export interface AgentEntry {
  agent: AgentFile;
  status: AgentStatus;
  /** The description and tools as registered. */
  description: string;
  tools: readonly string[] | undefined;
  model: string | undefined;
  droppedModel: string | undefined;
  notes: string[];
}

export interface AgentReport {
  entries: AgentEntry[];
  withheld: AgentFile[];
  /** Agents the user turned off in /rosetta imports. */
  off: AgentFile[];
  duplicates: Array<{ agent: AgentFile; winner: AgentFile }>;
  diagnostics: Diagnostic[];
  notLoaded: boolean;
}

export interface AgentsState {
  refresh(ctx: ExtensionContext): void;
  withheld(ctx: ExtensionContext): string[];
  /** Every agent found, whether it is registered or not, for /rosetta imports. */
  items(ctx: ExtensionContext): ImportItem[];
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

function definitionOf(
  agent: AgentFile,
  known: readonly KnownModel[],
  parent: ParentModel | undefined,
): { definition: Definition; model?: string; droppedModel?: string; notes: string[] } {
  const notes: string[] = [];
  let description = agent.description.replace(/\s+/g, " ").trim();
  if (description.length > SUBAGENTURA.descriptionMax) {
    description = `${description.slice(0, SUBAGENTURA.descriptionMax - 1)}…`;
    notes.push(`description shortened to ${SUBAGENTURA.descriptionMax} characters`);
  }
  const definition: Definition = { description, systemPrompt: agent.systemPrompt.trim() };
  if (agent.tools !== undefined) definition.tools = [...agent.tools];
  if (agent.thinkingLevel !== undefined) definition.thinkingLevel = agent.thinkingLevel;
  if (agent.model === undefined) return { definition, notes };
  const resolved = resolveModel(agent.model, known, {
    ...(parent ? { parent } : {}),
    accept: (value) => SUBAGENTURA.model.test(value),
  });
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

  const refresh = (ctx: ExtensionContext, model?: ParentModel) => {
    dispose();
    const parent =
      model ?? (ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined);
    const trusted = readTrust(ctx.cwd).state === "trusted";
    const found = discoverAgents(harnesses, ctx.cwd);
    const next: AgentReport = {
      entries: [],
      withheld: [],
      off: [],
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
    const selection = readSelection();
    for (const { agent } of ordered) {
      if (!selection.on(agentKey(agent.path), false)) {
        next.off.push(agent);
        continue;
      }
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
      const built = definitionOf(agent, known, parent);
      const clash = profileClash(ctx, agent.name);
      const status: AgentStatus = clash
        ? { kind: "clash", profile: clash }
        : emit(agent.name, built.definition);
      if (status.kind === "not-loaded") next.notLoaded = true;
      next.entries.push({
        agent,
        status,
        description: built.definition.description,
        tools: built.definition.tools,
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

  pi.on("model_select", (event, ctx) => {
    if (report?.entries.some((entry) => entry.agent.model?.followParent))
      refresh(ctx, { provider: event.model.provider, id: event.model.id });
  });

  pi.on("before_agent_start", (event) => {
    const sections = event.systemPromptOptions.sections;
    const listed = (report?.entries ?? []).filter((entry) => entry.status.kind === "registered");
    if (!listed.length) {
      delete sections[AGENT_LIST.section];
      return;
    }
    sections[AGENT_LIST.section] = [
      AGENT_LIST.heading,
      ...listed.map((entry) => {
        const tools =
          entry.tools === undefined ? "" : ` (tools: ${entry.tools.join(", ") || "none"})`;
        return `- ${entry.agent.name}: ${entry.description}${tools}`;
      }),
    ].join("\n");
  });

  const statusText = (status: AgentStatus): string => {
    switch (status.kind) {
      case "registered":
        return "registered";
      case "not-loaded":
        return "not registered";
      case "rejected":
        return `not registered: pi-subagentura refused it: ${status.error}`;
      case "clash":
        return `not registered: the pi-subagentura profile ${displayPath(status.profile)} has the same name`;
    }
  };

  return {
    refresh,
    withheld(ctx) {
      const selection = readSelection();
      return discoverAgents(harnesses, ctx.cwd)
        .agents.filter(
          ({ agent }) => agent.scope === "project" && selection.on(agentKey(agent.path), false),
        )
        .map(({ agent }) => `${agent.harness} agent ${agent.name}: ${displayPath(agent.path)}`);
    },
    items(ctx) {
      const trusted = readTrust(ctx.cwd).state === "trusted";
      return discoverAgents(harnesses, ctx.cwd).agents.map(({ agent }) => ({
        key: agentKey(agent.path),
        kind: "agent" as const,
        harness: agent.harness,
        name: agent.name,
        path: agent.path,
        scope: agent.scope,
        bundled: false,
        ...(agent.scope === "project" && !trusted ? { held: "waits for project trust" } : {}),
      }));
    },
    diagnostics: () => report?.diagnostics ?? [],
    lines() {
      const lines = ["**Agents**"];
      if (!report || report.entries.length + report.withheld.length + report.off.length === 0)
        lines.push("- none");
      for (const entry of report?.entries ?? []) {
        const parts = [statusText(entry.status)];
        if (entry.model) parts.push(`model ${entry.model}`);
        if (entry.droppedModel) parts.push(`model dropped: ${entry.droppedModel}`);
        if (entry.agent.thinkingLevel) parts.push(`thinking ${entry.agent.thinkingLevel}`);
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
      for (const agent of report?.off ?? [])
        lines.push(`- ${agent.name} (${where(harnesses, agent)}) (turned off in /rosetta imports)`);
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
