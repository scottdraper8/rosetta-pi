import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asRecord, errorMessage, isFile } from "../../shared.js";
import { matcherForm, matcherSelects } from "../common/matcher.js";
import type {
  CombinationPolicy,
  Diagnostic,
  EnvPlan,
  EventBinding,
  EventData,
  ExecResult,
  HookDiscovery,
  HookDiscoveryContext,
  HookHandler,
  HookOutcome,
  HookProtocol,
  Scope,
  SpawnPlan,
  ToolView,
  TurnUsage,
} from "../types.js";
import {
  type ConfigLayer,
  configStack,
  diagnostic,
  enabledLayers,
  hooksFeature,
  requirements,
} from "./config.js";
import { parseCodexOutput, spillOutcome } from "./output.js";
import {
  type CodexEvent,
  DECLINED,
  EVENT_ORDER,
  EVENTS,
  HANDLER,
  HOME,
  MATCHER,
  OUTPUT,
  PAYLOAD,
  REQUIREMENTS,
  SPAWN,
  SPILL,
  TOOLS,
  UNBOUND_EVENTS,
  type UnboundEvent,
} from "./profile.js";
import {
  type CommandDeclaration,
  contextLimit,
  type Declaration,
  hookHash,
  hookKey,
  type McpToolDeclaration,
  timeoutSeconds,
  usesMatcher,
} from "./trust.js";
import { codexToolViews, toolResponse } from "./views.js";

interface CodexHandler {
  event: CodexEvent;
  command: string;
  includeWorkspaceRoots: boolean;
  contextLimit: number;
  /** The handler's index in Codex's hook list, which names its runs. */
  displayOrder: number;
}

const handlerData = new WeakMap<HookHandler, CodexHandler>();

function isBound(name: string): name is CodexEvent {
  return Object.hasOwn(EVENTS, name);
}

function isUnbound(name: string): name is UnboundEvent {
  return Object.hasOwn(UNBOUND_EVENTS, name);
}

type Entry =
  | {
      type: "command";
      declaration: CommandDeclaration;
      commandWindows: string | undefined;
      ignored: string[];
    }
  | { type: "mcp_tool"; declaration: McpToolDeclaration }
  | { type: "prompt" | "agent" };

interface Group {
  matcher: string | undefined;
  entries: Entry[];
}

class ShapeError extends Error {}

const isCount = (value: unknown) =>
  (typeof value === "number" && Number.isInteger(value) && value >= 0) ||
  (typeof value === "bigint" && value >= 0n);

function optional<T>(
  value: unknown,
  check: (value: unknown) => boolean,
  what: string,
): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (!check(value)) throw new ShapeError(`${what} has the wrong type`);
  return value as T;
}

function flag(value: unknown, what: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new ShapeError(`${what} is not a boolean`);
  return value;
}

const isString = (value: unknown) => typeof value === "string";

function readEntry(raw: unknown, where: string): Entry {
  const handler = asRecord(raw);
  if (!handler) throw new ShapeError(`${where} is not an object`);
  const type = handler.type;
  if (type === undefined) throw new ShapeError(`${where} is missing the required type`);
  const onFailure = optional<string>(
    handler.onFailure,
    (value) => (HANDLER.failurePolicies as readonly unknown[]).includes(value),
    `${where}.onFailure`,
  );
  if (type !== HANDLER.runnableType && type !== HANDLER.mcpToolType) {
    if (type === "prompt" || type === "agent") return { type };
    throw new ShapeError(`${where} has unknown type ${JSON.stringify(type)}`);
  }
  const timeout = optional<number | bigint>(handler.timeout, isCount, `${where}.timeout`);
  const limit = optional<number | bigint>(
    handler.additionalContextLimit,
    isCount,
    `${where}.additionalContextLimit`,
  );
  const shared = {
    timeout: timeout === undefined ? undefined : Number(timeout),
    statusMessage: optional<string>(handler.statusMessage, isString, `${where}.statusMessage`),
    onFailure,
    includeWorkspaceRoots: flag(handler.includeWorkspaceRoots, `${where}.includeWorkspaceRoots`),
    additionalContextLimit: limit === undefined ? undefined : Number(limit),
  };
  if (type === HANDLER.mcpToolType) {
    if (typeof handler.server !== "string" || typeof handler.tool !== "string")
      throw new ShapeError(`${where} needs string server and tool`);
    const input = handler.input === undefined ? {} : asRecord(handler.input);
    if (!input || !Object.values(input).every(tomlRepresentable))
      throw new ShapeError(`${where}.input must be an object representable as TOML`);
    return {
      type,
      declaration: { type, server: handler.server, tool: handler.tool, input, ...shared },
    };
  }
  if (typeof handler.command !== "string") throw new ShapeError(`${where}.command is not a string`);
  return {
    type: "command",
    ignored: (HANDLER.ignoredKeys as readonly string[]).filter((key) => handler[key] !== undefined),
    commandWindows: optional<string>(
      handler.commandWindows ?? handler.command_windows,
      isString,
      `${where}.commandWindows`,
    ),
    declaration: {
      type,
      command: handler.command,
      async: flag(handler.async, `${where}.async`),
      ...shared,
    },
  };
}

function tomlRepresentable(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.every(tomlRepresentable);
  if (typeof value === "object") return Object.values(value).every(tomlRepresentable);
  return true;
}

/** The events of a hooks table as Codex's serde types read it; any type error rejects the whole table. */
function readEvents(
  table: Record<string, unknown>,
  ignoredKeys: readonly string[],
  diagnostics: Diagnostic[],
  path: string,
): Map<string, Group[]> {
  const events = new Map<string, Group[]>();
  for (const [event, value] of Object.entries(table)) {
    if (ignoredKeys.includes(event)) continue;
    if (!isBound(event) && !isUnbound(event)) {
      diagnostics.push(
        diagnostic("skipped", path, event, `${event} is not a Codex hook event; Codex ignores it`),
      );
      continue;
    }
    if (!Array.isArray(value)) throw new ShapeError(`${event} is not a list of matcher groups`);
    events.set(
      event,
      value.map((rawGroup, groupIndex) => {
        const where = `${event}[${groupIndex}]`;
        const group = asRecord(rawGroup);
        if (!group) throw new ShapeError(`${where} is not a matcher group object`);
        const matcher = optional<string>(group.matcher, isString, `${where}.matcher`);
        if (group.hooks !== undefined && !Array.isArray(group.hooks))
          throw new ShapeError(`${where}.hooks is not a list`);
        const hooks = (group.hooks as unknown[] | undefined) ?? [];
        return {
          matcher,
          entries: hooks.map((raw, index) => readEntry(raw, `${where}.hooks[${index}]`)),
        };
      }),
    );
  }
  return events;
}

interface HookSource {
  path: string;
  scope: Scope;
  managed: boolean;
  events: Map<string, Group[]>;
}

function jsonSource(layer: ConfigLayer, diagnostics: Diagnostic[]): HookSource | undefined {
  const path = join(layer.hooksFolder, HOME.hooksFile);
  if (!isFile(path)) return undefined;
  const invalid = (message: string) => {
    diagnostics.push(
      diagnostic("invalid", path, undefined, `failed to parse hooks config: ${message}`),
    );
    return undefined;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return invalid(errorMessage(error));
  }
  const file = asRecord(parsed);
  if (!file) return invalid("the file is not a JSON object");
  const unknown = Object.keys(file).find(
    (key) => !(HANDLER.fileKeys as readonly string[]).includes(key),
  );
  if (unknown !== undefined) return invalid(`unknown field ${unknown}`);
  if (
    file.description !== undefined &&
    file.description !== null &&
    typeof file.description !== "string"
  )
    return invalid("description is not a string");
  if (file.hooks === undefined) return undefined;
  const table = asRecord(file.hooks);
  if (!table) return invalid("hooks is not an object");
  try {
    return { path, ...sourceFacts(layer), events: readEvents(table, [], diagnostics, path) };
  } catch (error) {
    if (error instanceof ShapeError) return invalid(error.message);
    throw error;
  }
}

function sourceFacts(layer: ConfigLayer): { scope: Scope; managed: boolean } {
  return {
    scope: layer.kind === "system" ? "managed" : layer.kind,
    managed: layer.managed,
  };
}

function tomlSource(layer: ConfigLayer, diagnostics: Diagnostic[]): HookSource | undefined {
  const value = layer.config.hooks;
  if (value === undefined) return undefined;
  const table = asRecord(value);
  const invalid = (message: string) => {
    diagnostics.push(diagnostic("invalid", layer.configPath, "hooks", message));
    return undefined;
  };
  if (!table) return invalid("[hooks] is not a table");
  try {
    return {
      path: layer.configPath,
      ...sourceFacts(layer),
      events: readEvents(table, ["state"], diagnostics, layer.configPath),
    };
  } catch (error) {
    if (error instanceof ShapeError) return invalid(error.message);
    throw error;
  }
}

interface HookState {
  enabled: boolean | undefined;
  trustedHash: string | undefined;
}

function hookStates(layers: readonly ConfigLayer[]): Map<string, HookState> {
  const states = new Map<string, HookState>();
  for (const layer of layers) {
    if (layer.kind !== "user") continue;
    const table = asRecord(asRecord(layer.config.hooks)?.state) ?? {};
    for (const [rawKey, value] of Object.entries(table)) {
      const entry = asRecord(value);
      if (!entry) continue;
      const { enabled, trusted_hash: hash, trusted_content_hash: content } = entry;
      if (enabled !== undefined && typeof enabled !== "boolean") continue;
      if (hash !== undefined && typeof hash !== "string") continue;
      if (content !== undefined && typeof content !== "string") continue;
      const key = rawKey.trim();
      const previous = states.get(key);
      states.set(key, {
        enabled: (enabled as boolean | undefined) ?? previous?.enabled,
        trustedHash: (hash as string | undefined) ?? previous?.trustedHash,
      });
    }
  }
  return states;
}

const PRECEDENCE: Readonly<Record<Scope, number>> = { managed: 3, project: 2, user: 1 };

const hasEvents = (source: HookSource) =>
  [...source.events.values()].some((groups) => groups.length > 0);

function discover(ctx: HookDiscoveryContext): HookDiscovery {
  const stack = configStack(ctx);
  const diagnostics: Diagnostic[] = [
    ...stack.diagnostics,
    diagnostic("unsupported", undefined, "plugins", DECLINED.plugins),
    diagnostic("unsupported", undefined, "managed config", DECLINED.managedSources),
  ];
  const handlers: HookHandler[] = [];
  if (!stack.home.usable) return { handlers, diagnostics };
  const managed = requirements(ctx);
  if (managed.error)
    diagnostics.push(diagnostic("invalid", managed.path, undefined, managed.error));
  const layers = enabledLayers(stack);
  const states = hookStates(layers);
  const feature = hooksFeature(stack);
  const sources: HookSource[] = [];
  if (managed.hooks) {
    try {
      sources.push({
        path: managed.hooksSource,
        scope: "managed",
        managed: true,
        events: readEvents(
          managed.hooks,
          [REQUIREMENTS.managedDirKey, REQUIREMENTS.windowsManagedDirKey],
          diagnostics,
          managed.path,
        ),
      });
    } catch (error) {
      if (!(error instanceof ShapeError)) throw error;
      diagnostics.push(diagnostic("invalid", managed.path, "hooks", error.message));
    }
  }
  const visited = new Set<string>();
  for (const layer of layers) {
    const found: HookSource[] = [];
    if (!visited.has(layer.hooksFolder)) {
      visited.add(layer.hooksFolder);
      const json = jsonSource(layer, diagnostics);
      if (json) found.push(json);
    }
    const toml = tomlSource(layer, diagnostics);
    if (toml) found.push(toml);
    if (managed.managedOnly && !layer.managed) {
      for (const source of found)
        diagnostics.push(
          diagnostic(
            "disabled",
            source.path,
            undefined,
            `not run: ${managed.path} sets ${REQUIREMENTS.managedOnlyKey}`,
          ),
        );
      continue;
    }
    const [fromJson, fromToml] = found;
    if (fromJson && fromToml && hasEvents(fromJson) && hasEvents(fromToml))
      diagnostics.push(
        diagnostic(
          "invalid",
          fromToml.path,
          "hooks",
          `loading hooks from both ${fromJson.path} and ${fromToml.path}; prefer a single representation for this layer`,
        ),
      );
    sources.push(...found);
  }
  let switchedOff = 0;
  let listed = 0;
  const rank = (event: string) => (EVENT_ORDER as readonly string[]).indexOf(event);
  for (const source of sources) {
    const events = [...source.events].sort(([a], [b]) => rank(a) - rank(b));
    for (const [event, groups] of events) {
      groups.forEach((group, groupIndex) => {
        const matcher = usesMatcher(event) ? group.matcher : undefined;
        const subjectOf = (handlerIndex: number) =>
          hookKey(source.path, event, groupIndex, handlerIndex);
        if (matcher !== undefined) {
          const form = matcherForm(MATCHER, matcher);
          if (form.kind === "invalid") {
            if (group.entries.length)
              diagnostics.push(
                diagnostic(
                  "invalid",
                  source.path,
                  subjectOf(0),
                  `invalid matcher ${JSON.stringify(matcher)}: ${form.error}; the group's hooks do not run`,
                ),
              );
            return;
          }
        }
        group.entries.forEach((entry, handlerIndex) => {
          const key = subjectOf(handlerIndex);
          const problem = (kind: Diagnostic["kind"], message: string) =>
            diagnostics.push(diagnostic(kind, source.path, key, message));
          if (entry.type !== "command" && entry.type !== HANDLER.mcpToolType) {
            problem(
              "unsupported",
              `${entry.type} hooks are not supported yet by Codex, which skips them`,
            );
            return;
          }
          const declaration: Declaration =
            entry.type === "command" && ctx.platform === "win32"
              ? { ...entry.declaration, command: entry.commandWindows ?? entry.declaration.command }
              : entry.declaration;
          const async = declaration.type === "command" && declaration.async;
          const blocks = declaration.onFailure === HANDLER.blockPolicy;
          if (
            blocks &&
            (event === "SessionEnd" ||
              event === "PreModelRequest" ||
              event === "PostModelRequest" ||
              async)
          ) {
            problem(
              "invalid",
              "onFailure: block needs a synchronous hook on an event that can block; Codex skips this hook",
            );
            return;
          }
          const what =
            declaration.type === "command"
              ? declaration.command
              : `${declaration.type} ${declaration.server}/${declaration.tool}`;
          if (declaration.type === "command" && !declaration.command.trim()) {
            problem("skipped", "empty hook command; Codex skips it");
            return;
          }
          if (declaration.type === HANDLER.mcpToolType) {
            if (event === "SessionEnd") {
              problem("skipped", "Codex does not run mcp_tool hooks on SessionEnd");
              return;
            }
            if (!declaration.server.trim() || !declaration.tool.trim()) {
              problem("skipped", "empty mcp_tool server or tool; Codex skips it");
              return;
            }
          }
          const displayOrder = listed++;
          const state = states.get(key);
          if (!source.managed && state?.enabled === false) {
            problem("disabled", `${what}: disabled by [hooks.state] enabled = false`);
            return;
          }
          if (!source.managed) {
            const current = hookHash(event, matcher, declaration);
            if (state?.trustedHash !== current) {
              problem(
                "untrusted",
                state?.trustedHash === undefined
                  ? `${what}: not trusted in Codex; review it in Codex so [hooks.state] records its trusted_hash`
                  : `${what}: changed since it was trusted in Codex; review it again`,
              );
              return;
            }
          }
          if (!feature.enabled) {
            switchedOff += 1;
            return;
          }
          if (!isBound(event)) {
            problem("unsupported", `${event} has no Pi equivalent; its hooks do not run`);
            return;
          }
          const runsAsync = async && !(HANDLER.syncOnlyEvents as readonly string[]).includes(event);
          const failClosed = blocks && EVENTS[event].failClosed && !runsAsync;
          if (declaration.type === HANDLER.mcpToolType) {
            problem(
              "unsupported",
              failClosed
                ? `mcp_tool hooks are not run by rosetta, and with onFailure: block every ${event} it selects is blocked`
                : "mcp_tool hooks are not run by rosetta",
            );
            if (!failClosed) return;
          } else
            for (const ignored of entry.type === "command" ? entry.ignored : [])
              problem("skipped", `Codex ignores the ${ignored} key; the command runs as written`);
          const command = declaration.type === "command" ? declaration.command : "";
          const handler: HookHandler = {
            harness: "codex",
            name: key,
            source: source.path,
            scope: source.scope,
            nativeEvent: event,
            matcher: group.matcher,
            type: declaration.type,
            command: command || what,
            identity: declaration.type === "command" ? command : JSON.stringify(declaration),
            timeoutMs: timeoutSeconds(event, declaration.timeout) * 1000,
            execution: runsAsync ? "async" : "sync",
            failClosed,
            folderTrust: "not-required",
            precedence: PRECEDENCE[source.scope],
            unsupported:
              declaration.type === HANDLER.mcpToolType
                ? "rosetta does not run mcp_tool hooks"
                : undefined,
          };
          handlerData.set(handler, {
            event,
            command,
            includeWorkspaceRoots: declaration.includeWorkspaceRoots,
            contextLimit: contextLimit(event, declaration) ?? HANDLER.defaultContextLimit,
            displayOrder,
          });
          handlers.push(handler);
        });
      });
    }
  }
  if (switchedOff > 0)
    diagnostics.push(
      diagnostic(
        "disabled",
        undefined,
        feature.key,
        `Codex hooks are switched off by ${feature.key}; ${switchedOff} hook(s) do not run`,
      ),
    );
  return { handlers, diagnostics };
}

function startSource(binding: EventBinding, data: EventData): string {
  return binding.moment === "compact_after"
    ? PAYLOAD.compactSource
    : PAYLOAD.sources[data.session.startReason];
}

function trigger(data: EventData): string {
  return data.compaction ? PAYLOAD.triggers[data.compaction.reason] : PAYLOAD.triggers.manual;
}

function selects(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): boolean {
  const own = handlerData.get(handler);
  if (!own) return false;
  switch (EVENTS[own.event].matcher) {
    case "none":
      return true;
    case "tool":
      return matcherSelects(MATCHER, handler.matcher, view?.matchNames ?? []);
    case "source":
      return matcherSelects(MATCHER, handler.matcher, [startSource(binding, data)]);
    case "reason":
      return matcherSelects(MATCHER, handler.matcher, [PAYLOAD.sessionEndReason]);
    case "trigger":
      return matcherSelects(MATCHER, handler.matcher, [trigger(data)]);
  }
}

function policy(): CombinationPolicy {
  return {
    execution: "parallel",
    stopOn: [],
    blockReason: "first",
    rewrite: "last-completed",
    chainInput: false,
    chainOutput: false,
    blockDropsContext: false,
    budgetMs: undefined,
  };
}

function turnId(data: EventData): string {
  return data.prompt?.id ?? data.turn?.id ?? data.session.id;
}

function payload(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const event = handler.nativeEvent as CodexEvent;
  const session = data.session;
  const transcript = session.file ?? null;
  const model = data.model ?? "";
  const roots =
    handlerData.get(handler)?.includeWorkspaceRoots &&
    (PAYLOAD.workspaceRootsEvents as readonly string[]).includes(event);
  const head = (turn: boolean) => ({
    session_id: session.id,
    ...(turn ? { turn_id: turnId(data) } : {}),
    transcript_path: transcript,
    ...(roots ? { workspace_roots: [session.cwd] } : {}),
    cwd: session.cwd,
    hook_event_name: event,
  });
  const mode = { permission_mode: PAYLOAD.permissionMode };
  const call = data.tool?.call;
  const tool = {
    tool_name: view?.name ?? call?.name ?? "",
    tool_input: view?.input ?? call?.input ?? {},
  };
  const toolUseId = {
    tool_use_id: call?.callId ?? "",
    ...(tool.tool_name === TOOLS.applyPatch ? { tool_target_is_remote: false } : {}),
  };
  switch (event) {
    case "SessionStart":
      return { ...head(false), model, ...mode, source: startSource(binding, data) };
    case "UserPromptSubmit":
      return { ...head(true), model, ...mode, prompt: data.prompt?.text ?? "" };
    case "PreToolUse":
      return { ...head(true), model, ...mode, ...tool, ...toolUseId };
    case "PostToolUse": {
      const result = data.tool?.result;
      return {
        ...head(true),
        model,
        ...mode,
        ...tool,
        tool_response: call && result ? toolResponse(call, result, view) : "",
        ...toolUseId,
      };
    }
    case "Stop":
      return {
        ...head(true),
        model,
        ...mode,
        stop_hook_active: data.stop?.active ?? false,
        last_assistant_message: data.settle?.lastAssistantText || null,
      };
    case "PreCompact":
    case "PostCompact":
      return { ...head(true), model, trigger: trigger(data) };
    case "SessionEnd":
      return { ...head(false), reason: PAYLOAD.sessionEndReason };
    case "Interrupt":
      return { ...head(true), model, ...mode };
    case "PreModelRequest":
    case "PostModelRequest": {
      const request = {
        kind: PAYLOAD.requestKind,
        request_id: data.turn?.id ?? turnId(data),
        attempt_number: PAYLOAD.attemptNumber,
        session_id: session.id,
        thread_id: session.id,
        turn_id: turnId(data),
        cwd: session.cwd,
        transcript_path: transcript,
        model,
        hook_event_name: event,
      };
      if (event === "PreModelRequest") return request;
      const end = data.turnEnd;
      const status = PAYLOAD.modelStatus[end?.outcome ?? "completed"];
      const completed = status === PAYLOAD.modelStatus.completed;
      return {
        ...request,
        status,
        error: status === PAYLOAD.modelStatus.error ? (end?.errorMessage ?? null) : null,
        token_usage: completed && end?.usage ? tokenUsage(end.usage) : null,
        response_id: completed ? (end?.responseId ?? null) : null,
      };
    }
  }
}

/** Codex's TokenUsage counts cached and cache-write tokens in input_tokens; Pi's input excludes both. */
function tokenUsage(usage: TurnUsage): Record<string, number> {
  return {
    input_tokens: usage.input + usage.cacheRead + usage.cacheWrite,
    cached_input_tokens: usage.cacheRead,
    cache_write_input_tokens: usage.cacheWrite,
    output_tokens: usage.output,
    reasoning_output_tokens: usage.reasoning ?? 0,
    total_tokens: usage.totalTokens,
  };
}

function env(): EnvPlan {
  const blocked = new Set(SPAWN.nonInheritable.map((name) => name.toUpperCase()));
  const unset = [
    ...new Set([
      ...SPAWN.nonInheritable,
      ...Object.keys(process.env).filter((name) => blocked.has(name.toUpperCase())),
    ]),
  ];
  return { set: {}, unset };
}

function lookup(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fold: boolean,
) {
  if (!fold) return environment[name];
  const key = Object.keys(environment).find((key) => key.toUpperCase() === name);
  return key === undefined ? undefined : environment[key];
}

function spawn(
  handler: HookHandler,
  _data: EventData,
  environment: Readonly<Record<string, string | undefined>>,
): SpawnPlan {
  const command = handlerData.get(handler)?.command ?? handler.command;
  if (process.platform === "win32")
    return {
      kind: "shell",
      shell: lookup(environment, SPAWN.windowsShellEnv, true) ?? SPAWN.windowsShellFallback,
      shellArgs: SPAWN.windowsShellArgs,
      command,
    };
  return {
    kind: "shell",
    shell: lookup(environment, SPAWN.shellEnv, false) ?? SPAWN.shellFallback,
    shellArgs: SPAWN.shellArgs,
    command,
  };
}

const xmlText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Codex's Stop continuation fragment, naming the run by event, list position and source file. */
function hookPrompt(handler: HookHandler, text: string): string {
  const order = handlerData.get(handler)?.displayOrder ?? 0;
  const id = xmlText(`${OUTPUT.stopRunLabel}:${order}:${handler.source}`).replaceAll('"', "&quot;");
  return `<${OUTPUT.hookPrompt} ${OUTPUT.hookRunId}="${id}">${xmlText(text)}</${OUTPUT.hookPrompt}>`;
}

function blockedCall(view: ToolView | undefined, reason: string): string {
  const name = view?.name ?? "";
  const trimmed = reason.replace(/\.+$/, "");
  return (OUTPUT.commandTools as readonly string[]).includes(name)
    ? `${OUTPUT.commandBlocked}${trimmed}`
    : `${OUTPUT.toolBlocked}${trimmed}${OUTPUT.blockedTool}${name}`;
}

function parse(
  handler: HookHandler,
  _binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
  result: ExecResult,
): HookOutcome {
  const event = handler.nativeEvent as CodexEvent;
  const outcome = spillOutcome(
    event,
    parseCodexOutput(event, result, handler.execution === "sync"),
    handlerData.get(handler)?.contextLimit ?? HANDLER.defaultContextLimit,
    join(tmpdir(), SPILL.dir, data.session.id),
  );
  if (event === "PreToolUse" && outcome.block !== undefined)
    outcome.block = blockedCall(view, outcome.block);
  if (event === "Stop" && outcome.continueWith !== undefined)
    outcome.continueWith = hookPrompt(handler, outcome.continueWith);
  if (
    outcome.failure !== undefined &&
    handler.failClosed &&
    (event === "SessionStart" || event === "PostCompact")
  )
    return {
      ...outcome,
      halt: {
        reason: `${event} hook failed. This hook is configured to block continuation on failure.`,
        timing: "now",
      },
    };
  return outcome;
}

const bindings: EventBinding[] = [
  ...(Object.entries(EVENTS) as Array<[CodexEvent, (typeof EVENTS)[CodexEvent]]>).map(
    ([event, facts]): EventBinding => {
      const binding: EventBinding = { nativeEvent: event, moment: facts.moment, role: facts.role };
      switch (event) {
        case "PostToolUse":
          return {
            ...binding,
            when: (data) =>
              data.tool?.result?.isError === false ||
              (data.tool?.call.name === "bash" && data.tool.call.mcp === undefined),
          };
        case "Stop":
          return { ...binding, when: (data) => data.settle?.outcome === "completed" };
        case "Interrupt":
          return { ...binding, when: (data) => data.interrupt?.cause === "user" };
        default:
          return binding;
      }
    },
  ),
  { nativeEvent: "SessionStart", moment: "compact_after", role: "session-context" },
];

export const codexHooks: HookProtocol = {
  rediscover: "session",
  discover,
  bindings,
  toolViews: codexToolViews,
  selects,
  dedupeKey: () => undefined,
  policy,
  payload,
  stdin: (value) => JSON.stringify(value),
  cwd: (_handler, data) => data.session.cwd,
  env,
  spawn,
  outputLimitBytes: SPAWN.outputLimitBytes,
  asyncConcurrency: SPAWN.asyncConcurrency,
  parse,
  toolContext: "message",
  stopFeedback: (text) => text,
  continuation: () => ({ max: undefined, reset: "prompt", consultAtCap: true }),
  sessionSource: (reason) =>
    reason === "compact" ? PAYLOAD.compactSource : PAYLOAD.sources[reason],
  endReason: () => PAYLOAD.sessionEndReason,
};
