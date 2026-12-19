import { asNumber, asRecord, asString } from "../shared.js";
import type { HookEvent, HookFormat, HookHandler } from "./config.js";

export interface ToolView {
  name: string;
  input: Record<string, unknown>;
  names: string[];
}

export interface ToolData {
  piName: string;
  id: string;
  input: Record<string, unknown>;
  output?: string;
  isError?: boolean;
}

export interface EventData {
  event: HookEvent;
  sessionId: string;
  transcriptPath: string | undefined;
  cwd: string;
  root: string;
  model: string | undefined;
  turnId: string;
  turnIndex: number;
  lastUserInput: string;
  tool?: ToolData;
  prompt?: string;
  source?: string;
  reason?: string;
  trigger?: "manual" | "auto";
  customInstructions?: string | undefined;
  stopActive?: boolean;
  lastAssistantMessage?: string;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

export interface HookOutcome {
  handler: HookHandler;
  block?: string;
  ask?: string;
  context: string[];
  updatedInput?: unknown;
  mergeInput: boolean;
  replaceOutput?: string;
  halt?: string;
  message?: string;
  failure?: string;
}

const GROK_TOOLS: Record<string, string> = {
  bash: "run_terminal_command",
  read: "read_file",
  edit: "search_replace",
  write: "search_replace",
  grep: "grep",
  find: "list_dir",
  ls: "list_dir",
};

const ANTIGRAVITY_TOOLS: Record<string, string> = {
  bash: "run_command",
  read: "read_file",
  edit: "edit_file",
  write: "write_file",
};

function compact(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

interface TextEdit {
  oldText: string;
  newText: string;
}

function textEdits(input: Record<string, unknown>): TextEdit[] {
  if (!Array.isArray(input.edits)) return [];
  return input.edits.flatMap((raw) => {
    const edit = asRecord(raw);
    const oldText = asString(edit?.oldText) ?? asString(edit?.old_string);
    const newText = asString(edit?.newText) ?? asString(edit?.new_string);
    return oldText !== undefined && newText !== undefined ? [{ oldText, newText }] : [];
  });
}

function patchText(tool: string, input: Record<string, unknown>): string {
  const path = asString(input.path) ?? "";
  const prefix = (marker: string, text: string) => text.split("\n").map((line) => marker + line);
  const body =
    tool === "write"
      ? [`*** Add File: ${path}`, ...prefix("+", asString(input.content) ?? "")]
      : [
          `*** Update File: ${path}`,
          ...textEdits(input).flatMap((edit) => [
            "@@",
            ...prefix("-", edit.oldText),
            ...prefix("+", edit.newText),
          ]),
        ];
  return ["*** Begin Patch", ...body, "*** End Patch"].join("\n");
}

function claudeView(tool: string, input: Record<string, unknown>): ToolView {
  const filePath = input.path;
  switch (tool) {
    case "bash":
      return {
        name: "Bash",
        input: compact({
          command: input.command,
          timeout: typeof input.timeout === "number" ? input.timeout * 1000 : undefined,
        }),
        names: ["Bash", tool],
      };
    case "read":
      return {
        name: "Read",
        input: compact({ file_path: filePath, offset: input.offset, limit: input.limit }),
        names: ["Read", tool],
      };
    case "edit": {
      const edits = textEdits(input);
      const single = edits.length === 1 ? edits[0] : undefined;
      return single
        ? {
            name: "Edit",
            input: {
              file_path: filePath,
              old_string: single.oldText,
              new_string: single.newText,
              replace_all: false,
            },
            names: ["Edit", "MultiEdit", tool],
          }
        : {
            name: "MultiEdit",
            input: {
              file_path: filePath,
              edits: edits.map((edit) => ({ old_string: edit.oldText, new_string: edit.newText })),
            },
            names: ["MultiEdit", "Edit", tool],
          };
    }
    case "write":
      return {
        name: "Write",
        input: { file_path: filePath, content: input.content },
        names: ["Write", tool],
      };
    case "grep":
      return {
        name: "Grep",
        input: compact({
          pattern: input.pattern,
          path: input.path,
          glob: input.glob,
          "-i": input.ignoreCase,
        }),
        names: ["Grep", tool],
      };
    case "find":
      return {
        name: "Glob",
        input: compact({ pattern: input.pattern, path: input.path }),
        names: ["Glob", tool],
      };
    case "ls":
      return { name: "LS", input: compact({ path: input.path }), names: ["LS", tool] };
    default:
      return { name: tool, input, names: [tool] };
  }
}

function withPathAlias(input: Record<string, unknown>): Record<string, unknown> {
  return typeof input.path === "string" ? { ...input, file_path: input.path } : input;
}

export function toolView(
  format: HookFormat,
  tool: string,
  input: Record<string, unknown>,
): ToolView {
  switch (format) {
    case "claude":
      return claudeView(tool, input);
    case "codex":
      if (tool === "bash")
        return { name: "Bash", input: { command: input.command }, names: ["Bash", tool] };
      if (tool === "edit" || tool === "write")
        return {
          name: "apply_patch",
          input: { command: patchText(tool, input) },
          names: ["apply_patch", "Edit", "Write", tool],
        };
      return { name: tool, input, names: [tool] };
    case "grok": {
      const name = GROK_TOOLS[tool] ?? tool;
      const claude = claudeView(tool, input);
      return { name, input: withPathAlias(input), names: [name, ...claude.names] };
    }
    case "antigravity": {
      const name = ANTIGRAVITY_TOOLS[tool] ?? tool;
      return { name, input: withPathAlias(input), names: [name, tool] };
    }
  }
}

export function applyUpdatedInput(
  view: ToolView,
  tool: string,
  input: Record<string, unknown>,
  updated: unknown,
  merge: boolean,
): string | undefined {
  let next = typeof updated === "string" ? { command: updated } : asRecord(updated);
  if (!next) return "its updated input is not an object";
  if (merge) next = { ...view.input, ...next };
  if (view.name === "apply_patch") return "Pi cannot apply a rewritten apply_patch input";
  switch (tool) {
    case "bash": {
      const command = asString(next.command);
      if (command === undefined) return "its updated input has no command";
      input.command = command;
      return undefined;
    }
    case "read":
    case "write":
    case "edit":
    case "grep":
    case "find":
    case "ls": {
      const path = asString(next.file_path) ?? asString(next.path);
      if (path !== undefined) input.path = path;
      if (tool === "write" && typeof next.content === "string") input.content = next.content;
      if (tool === "read") {
        for (const key of ["offset", "limit"] as const) {
          const value = asNumber(next[key]);
          if (value !== undefined) input[key] = value;
        }
      }
      if (tool === "edit") {
        const edits = Array.isArray(next.edits) ? textEdits(next) : textEdits({ edits: [next] });
        if (edits.length) input.edits = edits;
      }
      if ((tool === "grep" || tool === "find") && typeof next.pattern === "string")
        input.pattern = next.pattern;
      return undefined;
    }
    default:
      for (const key of Object.keys(input)) if (!(key in next)) delete input[key];
      Object.assign(input, next);
      return undefined;
  }
}

function snake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

export function grokEventName(name: string): string {
  return snake(name);
}

function claudePayload(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    session_id: data.sessionId,
    transcript_path: data.transcriptPath ?? null,
    cwd: data.cwd,
    hook_event_name: handler.nativeEvent,
    permission_mode: "default",
  };
  if (handler.format === "codex") {
    payload.model = data.model;
    payload.turn_id = data.turnId;
  } else if (data.event === "SessionStart") {
    payload.model = data.model;
  }
  if (view && data.tool) {
    payload.tool_name = view.name;
    payload.tool_input = view.input;
    payload.tool_use_id = data.tool.id;
    if (data.tool.output !== undefined) {
      if (handler.nativeEvent === "PostToolUseFailure") {
        payload.error = data.tool.output;
        payload.is_interrupt = false;
      } else if (handler.format === "codex") {
        payload.tool_response = data.tool.output;
      } else {
        payload.tool_response = compact({
          output: data.tool.output,
          success: !data.tool.isError,
          filePath: asString(data.tool.input.path),
        });
      }
    }
  }
  return compact({
    ...payload,
    prompt: data.prompt,
    source: data.source,
    reason: data.reason,
    trigger: data.trigger,
    custom_instructions: data.trigger ? (data.customInstructions ?? "") : undefined,
    stop_hook_active: data.stopActive,
    last_assistant_message: data.lastAssistantMessage,
  });
}

function grokPayload(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const turnScoped = !["SessionStart", "SessionEnd"].includes(data.event);
  const payload: Record<string, unknown> = {
    hookEventName: snake(handler.nativeEvent),
    hook_event_name: handler.nativeEvent,
    sessionId: data.sessionId,
    cwd: data.cwd,
    workspaceRoot: data.root,
    timestamp: new Date().toISOString(),
    permissionMode: "default",
    promptId: turnScoped ? data.turnId : undefined,
  };
  if (view && data.tool) {
    payload.toolName = view.name;
    payload.toolInput = view.input;
    payload.toolUseId = data.tool.id;
    payload.toolInputTruncated = false;
    if (data.tool.output !== undefined) {
      payload.toolResult = data.tool.output;
      payload.tool_response = data.tool.output;
      payload.toolResultTruncated = false;
    }
  }
  if (data.event === "Stop") {
    payload.reason = "end_turn";
    payload.backgroundTasks = [];
    payload.sessionCrons = [];
  }
  if (data.event === "Interrupt") {
    payload.reason = "user_interrupt";
    payload.cancelledBy = "user";
  }
  if (data.event === "StopFailure") payload.error = "unknown";
  return compact({
    reason: data.reason,
    ...payload,
    prompt: data.prompt,
    source: data.source,
    trigger: data.trigger,
    stopHookActive: data.stopActive,
    lastAssistantMessage: data.lastAssistantMessage,
  });
}

function antigravityPayload(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    conversationId: data.sessionId,
    rootConversationId: data.sessionId,
    workspacePaths: [data.root],
    transcriptPath: data.transcriptPath ?? "",
    artifactDirectoryPath: "",
    modelName: data.model ?? "",
    lastUserInput: data.lastUserInput,
    hookEventName: handler.nativeEvent,
    cwd: data.cwd,
  };
  if (view && data.tool) {
    payload.toolCall = { id: data.tool.id, name: view.name, args: view.input };
    payload.stepIdx = data.turnIndex;
    if (data.tool.output !== undefined) {
      payload.result = data.tool.isError ? "" : data.tool.output;
      payload.error = data.tool.isError ? data.tool.output : "";
    }
  }
  if (data.event === "PreModel" || data.event === "PostModel") {
    payload.invocationNum = data.turnIndex;
    payload.initialNumSteps = 0;
  }
  if (data.event === "Stop") {
    payload.executionNum = data.turnIndex;
    payload.terminationReason = "NO_TOOL_CALL";
    payload.error = "";
    payload.fullyIdle = true;
    payload.continuationActive = data.stopActive ?? false;
  }
  return payload;
}

export function buildPayload(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  switch (handler.format) {
    case "claude":
    case "codex":
      return claudePayload(handler, data, view);
    case "grok":
      return grokPayload(handler, data, view);
    case "antigravity":
      return antigravityPayload(handler, data, view);
  }
}

function eventValue(handler: HookHandler, data: EventData): string[] | undefined {
  switch (data.event) {
    case "SessionStart":
      return handler.format === "antigravity" ? undefined : [data.source ?? "startup"];
    case "SessionEnd":
      return [data.reason ?? "other"];
    case "PreCompact":
    case "PostCompact":
      return handler.format === "antigravity" ? undefined : [data.trigger ?? "auto"];
    case "Interrupt":
      if (handler.format === "claude") return ["user"];
      return handler.format === "grok" ? ["user_interrupt"] : undefined;
    case "StopFailure":
      return ["unknown"];
    default:
      return undefined;
  }
}

export function matcherMatches(matcher: string | undefined, candidates: string[]): boolean {
  const trimmed = matcher?.trim();
  if (!trimmed || trimmed === "*") return true;
  if (/^[\w\s,|-]+$/.test(trimmed)) {
    const names = trimmed
      .split(/[|,]/)
      .map((name) => name.trim())
      .filter(Boolean);
    return candidates.some((candidate) => names.includes(candidate));
  }
  try {
    const pattern = new RegExp(trimmed);
    return candidates.some((candidate) => pattern.test(candidate));
  } catch {
    return false;
  }
}

export function handlerMatches(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): boolean {
  if (view) return matcherMatches(handler.matcher, view.names);
  const value = eventValue(handler, data);
  return value === undefined || matcherMatches(handler.matcher, value);
}

function wildcard(pattern: string): RegExp {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "s");
}

export function conditionMatches(condition: string, view: ToolView): boolean {
  const match = condition.trim().match(/^([\w-]+)(?:\((.*)\))?$/s);
  if (!match?.[1] || !view.names.includes(match[1])) return false;
  const pattern = match[2];
  if (pattern === undefined || pattern === "*") return true;
  const subject =
    asString(view.input.command) ?? asString(view.input.file_path) ?? asString(view.input.path);
  if (subject === undefined) return false;
  const regex = wildcard(pattern);
  if (regex.test(subject)) return true;
  return subject
    .split(/&&|\|\||;|\|/)
    .map((part) => part.trim())
    .some((part) => regex.test(part));
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}

function parseJson(text: string): Record<string, unknown> | undefined {
  if (!text.startsWith("{")) return undefined;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function injectedText(steps: unknown): string[] {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((raw) => {
    const step = asRecord(raw);
    if (!step) return [];
    const system = asRecord(step.systemMessage);
    const ephemeral = asRecord(step.ephemeralMessage);
    const error = asRecord(step.errorMessage);
    const text =
      asString(system?.systemMessage) ??
      asString(step.systemMessage) ??
      asString(step.userMessage) ??
      asString(ephemeral?.systemMessage) ??
      asString(error?.userMessage);
    return text ? [text] : [];
  });
}

function parseAntigravity(
  outcome: HookOutcome,
  event: HookEvent,
  result: ExecResult,
  stdout: string,
): HookOutcome {
  if (result.code !== 0) {
    outcome.failure = `exit ${result.code}${result.stderr.trim() ? `: ${firstLine(result.stderr)}` : ""}`;
    return outcome;
  }
  if (!stdout) return outcome;
  const json = parseJson(stdout);
  if (!json) {
    outcome.failure = "its output is not a JSON object";
    return outcome;
  }
  const decision = asString(json.decision);
  const reason = asString(json.reason);
  if (event === "PreToolUse") {
    if (decision === "deny" || decision === "deny_unless_prior_grant")
      outcome.block = reason || "Blocked by a hook.";
    else if (decision === "ask" || decision === "force_ask")
      outcome.ask = reason || "A hook asked for confirmation.";
    const overwrite = asRecord(json.overwrite);
    if (overwrite && outcome.block === undefined) {
      outcome.updatedInput = overwrite;
      outcome.mergeInput = true;
    }
  } else if (event === "PostToolUse") {
    if (typeof json.overwriteResult === "string") outcome.replaceOutput = json.overwriteResult;
  } else if (event === "Stop") {
    if (decision === "continue") outcome.block = reason || "Continue working.";
  } else if (event === "SessionStart") {
    outcome.context.push(...injectedText(json.injectSteps));
  }
  return outcome;
}

export function parseOutcome(
  handler: HookHandler,
  event: HookEvent,
  result: ExecResult,
): HookOutcome {
  const outcome: HookOutcome = { handler, context: [], mergeInput: false };
  if (result.timedOut) {
    outcome.failure = "timed out";
    return outcome;
  }
  if (result.error) {
    outcome.failure = result.error;
    return outcome;
  }
  const stdout = result.stdout.trim();
  if (handler.format === "antigravity") return parseAntigravity(outcome, event, result, stdout);
  const stderr = result.stderr.trim();
  const json = parseJson(stdout);
  const specific = asRecord(json?.hookSpecificOutput) ?? {};
  const decision = asString(specific.permissionDecision) ?? asString(json?.decision);
  const reason = asString(specific.permissionDecisionReason) ?? asString(json?.reason);
  if (result.code === 2) {
    outcome.block = stderr || reason || "Blocked by a hook.";
    return outcome;
  }
  if (result.code !== 0) {
    outcome.failure = `exit ${result.code}${stderr ? `: ${firstLine(stderr)}` : ""}`;
    if (handler.format === "grok" && (decision === "deny" || decision === "block"))
      outcome.block = reason || "Blocked by a hook.";
    return outcome;
  }
  if (!json) {
    const plainContext =
      handler.format !== "grok" && (event === "SessionStart" || event === "UserPromptSubmit");
    if (stdout && plainContext) outcome.context.push(stdout);
    return outcome;
  }
  if (decision === "deny" || decision === "block") outcome.block = reason || "Blocked by a hook.";
  else if (decision === "ask") outcome.ask = reason || "A hook asked for confirmation.";
  if (specific.updatedInput !== undefined && outcome.block === undefined)
    outcome.updatedInput = specific.updatedInput;
  const context = asString(specific.additionalContext);
  if (context) outcome.context.push(context);
  if (json.continue === false) outcome.halt = asString(json.stopReason) || "Stopped by a hook.";
  const message = asString(json.systemMessage);
  if (message) outcome.message = message;
  const replacement = specific.updatedToolOutput ?? specific.updatedMCPToolOutput;
  if (typeof replacement === "string") outcome.replaceOutput = replacement;
  if (event === "Stop" && handler.format === "grok" && outcome.block === undefined && context) {
    outcome.block = context;
    outcome.context = [];
  }
  return outcome;
}

export function defaultTimeout(format: HookFormat, event: HookEvent): number {
  switch (format) {
    case "claude":
      return event === "UserPromptSubmit" || event === "Interrupt" ? 30 : 600;
    case "codex":
      return event === "Interrupt" ? 1 : 600;
    case "grok":
      if (event === "PostToolUse" || event === "Stop") return 600;
      if (event === "UserPromptSubmit") return 30;
      return event === "SessionEnd" ? 1.5 : 5;
    case "antigravity":
      return 30;
  }
}
