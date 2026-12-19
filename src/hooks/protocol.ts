import { resolve } from "node:path";
import { asNumber, asRecord, asString } from "../shared.js";
import type { HookEvent, HookFormat, HookHandler } from "./config.js";

export interface ToolView {
  name: string;
  input: Record<string, unknown>;
  names: string[];
  part?: number | undefined;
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
  stopCount?: number;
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
  view?: ToolView | undefined;
  replaceOutput?: string;
  halt?: string;
  message?: string;
  failure?: string;
}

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
        names: ["Bash"],
      };
    case "read":
      return {
        name: "Read",
        input: compact({ file_path: filePath, offset: input.offset, limit: input.limit }),
        names: ["Read"],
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
            names: ["Edit", "MultiEdit"],
          }
        : {
            name: "MultiEdit",
            input: {
              file_path: filePath,
              edits: edits.map((edit) => ({ old_string: edit.oldText, new_string: edit.newText })),
            },
            names: ["MultiEdit", "Edit"],
          };
    }
    case "write":
      return {
        name: "Write",
        input: { file_path: filePath, content: input.content },
        names: ["Write"],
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
        names: ["Grep"],
      };
    case "find":
      return {
        name: "Glob",
        input: compact({ pattern: input.pattern, path: input.path }),
        names: ["Glob"],
      };
    case "ls":
      return { name: "LS", input: compact({ path: input.path }), names: ["LS"] };
    default:
      return { name: tool, input, names: [tool] };
  }
}

const GROK_CLAUDE_NAMES: Record<string, string[]> = {
  run_terminal_command: ["Bash"],
  read_file: ["Read"],
  search_replace: ["Write", "Edit", "MultiEdit"],
  grep: ["Grep"],
  list_dir: ["Glob"],
};

function grokTool(name: string, input: Record<string, unknown>, part?: number): ToolView {
  return { name, input, names: [name, ...(GROK_CLAUDE_NAMES[name] ?? [])], part };
}

function grokViews(tool: string, input: Record<string, unknown>): ToolView[] {
  switch (tool) {
    case "bash":
      return [
        grokTool(
          "run_terminal_command",
          compact({
            command: input.command,
            timeout: typeof input.timeout === "number" ? input.timeout * 1000 : undefined,
          }),
        ),
      ];
    case "read":
      return [
        grokTool(
          "read_file",
          compact({ target_file: input.path, offset: input.offset, limit: input.limit }),
        ),
      ];
    case "write":
      return [
        grokTool("search_replace", {
          file_path: input.path,
          old_string: "",
          new_string: input.content,
        }),
      ];
    case "edit": {
      const edits = textEdits(input);
      return edits.map((edit, index) =>
        grokTool(
          "search_replace",
          { file_path: input.path, old_string: edit.oldText, new_string: edit.newText },
          edits.length > 1 ? index : undefined,
        ),
      );
    }
    case "grep":
      return [
        grokTool(
          "grep",
          compact({
            pattern: input.pattern,
            path: input.path,
            glob: input.glob,
            "-i": input.ignoreCase,
          }),
        ),
      ];
    case "ls":
      return [grokTool("list_dir", compact({ target_directory: input.path }))];
    default:
      return [{ name: tool, input, names: [tool] }];
  }
}

function antigravityView(tool: string, input: Record<string, unknown>): ToolView {
  const view = (name: string, args: Record<string, unknown>): ToolView => ({
    name,
    input: compact(args),
    names: [name],
  });
  switch (tool) {
    case "bash":
      return view("run_command", { CommandLine: input.command });
    case "read": {
      const offset = asNumber(input.offset);
      const limit = asNumber(input.limit);
      const start = offset ?? (limit !== undefined ? 1 : undefined);
      return view("read_file", {
        Path: input.path,
        StartLine: start,
        EndLine: start !== undefined && limit !== undefined ? start + limit - 1 : undefined,
      });
    }
    case "write":
      return view("write_file", { Path: input.path, Content: input.content, Overwrite: true });
    case "edit": {
      const edits = textEdits(input);
      const single = edits.length === 1 ? edits[0] : undefined;
      return single
        ? view("edit_file", {
            Path: input.path,
            Target: single.oldText,
            Replacement: single.newText,
          })
        : view("edit_file", {
            Path: input.path,
            Edits: edits.map((edit) => ({ Target: edit.oldText, Replacement: edit.newText })),
          });
    }
    default:
      return { name: tool, input, names: [tool] };
  }
}

export function toolViews(
  format: HookFormat,
  tool: string,
  input: Record<string, unknown>,
): ToolView[] {
  switch (format) {
    case "claude":
      return [claudeView(tool, input)];
    case "codex":
      if (tool === "bash")
        return [{ name: "Bash", input: { command: input.command }, names: ["Bash"] }];
      if (tool === "edit" || tool === "write")
        return [
          {
            name: "apply_patch",
            input: { command: patchText(tool, input) },
            names: ["apply_patch", "Edit", "Write"],
          },
        ];
      return [{ name: tool, input, names: [tool] }];
    case "grok":
      return grokViews(tool, input);
    case "antigravity":
      return [antigravityView(tool, input)];
  }
}

function pickString(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function editsFrom(next: Record<string, unknown>): TextEdit[] {
  const raw = Array.isArray(next.Edits)
    ? next.Edits
    : Array.isArray(next.edits)
      ? next.edits
      : [next];
  return raw.flatMap((item) => {
    const edit = asRecord(item);
    if (!edit) return [];
    const oldText = pickString(edit, "oldText", "old_string", "Target");
    const newText = pickString(edit, "newText", "new_string", "Replacement");
    return oldText !== undefined && newText !== undefined ? [{ oldText, newText }] : [];
  });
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
      const command = pickString(next, "command", "CommandLine");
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
      const path = pickString(next, "file_path", "target_file", "target_directory", "Path", "path");
      if (path !== undefined) input.path = path;
      if (tool === "write") {
        const content = pickString(next, "content", "Content", "new_string");
        if (content !== undefined) input.content = content;
      }
      if (tool === "read") {
        const start = asNumber(next.StartLine);
        const end = asNumber(next.EndLine);
        if (start !== undefined || end !== undefined) {
          const first = start ?? 1;
          input.offset = first;
          if (end !== undefined) input.limit = end - first + 1;
          else delete input.limit;
        }
        for (const key of ["offset", "limit"] as const) {
          const value = asNumber(next[key]);
          if (value !== undefined) input[key] = value;
        }
      }
      if (tool === "edit") {
        const edits = editsFrom(next);
        if (view.part !== undefined) {
          const current = textEdits(input);
          if (edits[0] && current[view.part]) {
            current[view.part] = edits[0];
            input.edits = current;
          }
        } else if (edits.length) input.edits = edits;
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

function grokResult(view: ToolView, data: EventData): unknown {
  const output = data.tool?.output ?? "";
  const path = asString(view.input.file_path) ?? asString(view.input.target_file);
  const absolute = path === undefined ? undefined : resolve(data.cwd, path);
  switch (view.name) {
    case "run_terminal_command":
      return { type: "Bash", command: view.input.command, output_for_prompt: output };
    case "read_file":
      return { type: "ReadFile", FileContent: { content: output, absolute_path: absolute } };
    case "list_dir": {
      const root = asString(view.input.target_directory) ?? ".";
      return {
        type: "ListDir",
        Content: { content: output, absolute_root_path: resolve(data.cwd, root) },
      };
    }
    case "search_replace":
      return {
        type: "SearchReplace",
        EditsApplied: {
          old_string: view.input.old_string,
          new_string: view.input.new_string,
          tool_output_for_prompt: output,
          absolute_path: absolute,
        },
      };
    default:
      return output;
  }
}

const GROK_ALIASES: Array<[string, string]> = [
  ["sessionId", "session_id"],
  ["transcriptPath", "transcript_path"],
  ["permissionMode", "permission_mode"],
  ["toolName", "tool_name"],
  ["toolInput", "tool_input"],
  ["toolResult", "tool_response"],
  ["toolUseId", "tool_use_id"],
  ["durationMs", "duration_ms"],
  ["isInterrupt", "is_interrupt"],
];

function grokPayload(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const turnScoped = !["SessionStart", "SessionEnd"].includes(data.event);
  const payload: Record<string, unknown> = {
    hookEventName: snake(handler.nativeEvent),
    sessionId: data.sessionId,
    cwd: data.cwd,
    workspaceRoot: data.root,
    timestamp: new Date().toISOString(),
    transcriptPath: data.transcriptPath,
    promptId: turnScoped ? data.turnId : undefined,
    permissionMode: "default",
  };
  if (view && data.tool) {
    payload.toolName = view.name;
    payload.toolUseId = data.tool.id;
    payload.toolInput = view.input;
    payload.toolInputTruncated = false;
    if (data.tool.output !== undefined) {
      if (handler.nativeEvent === "PostToolUseFailure") {
        payload.error = data.tool.output;
        payload.isInterrupt = false;
      } else {
        payload.toolResult = grokResult(view, data);
        payload.toolResultTruncated = false;
        payload.isBackgrounded = false;
      }
    }
  }
  switch (data.event) {
    case "SessionStart":
      payload.source = data.source;
      payload.modelId = data.model;
      break;
    case "SessionEnd":
      payload.reason = data.reason;
      break;
    case "UserPromptSubmit":
      payload.prompt = data.prompt;
      break;
    case "Stop":
      payload.reason = "end_turn";
      payload.stopHookActive = data.stopActive ?? false;
      payload.lastAssistantMessage = data.lastAssistantMessage || undefined;
      break;
    case "StopFailure":
      payload.error = "unknown";
      payload.lastAssistantMessage = data.lastAssistantMessage || undefined;
      break;
    case "Interrupt":
      payload.reason = "user_interrupt";
      payload.cancelledBy = "user";
      break;
    case "PreCompact":
    case "PostCompact":
      payload.source = data.trigger ?? "auto";
      break;
  }
  const result = compact(payload);
  for (const [camel, snakeKey] of GROK_ALIASES)
    if (camel in result && !(snakeKey in result)) result[snakeKey] = result[camel];
  result.hook_event_name = handler.nativeEvent;
  return result;
}

function protoCompact(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(
      ([, value]) => value !== undefined && value !== "" && value !== 0 && value !== false,
    ),
  );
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
    transcriptPath: data.transcriptPath,
    modelName: data.model,
    lastUserInput: data.lastUserInput,
    hookEventName: handler.nativeEvent,
    cwd: data.cwd,
  };
  if (view && data.tool) {
    payload.toolCall = { id: data.tool.id, name: view.name, args: view.input };
    payload.stepIdx = data.turnIndex;
    if (data.tool.isError) payload.error = data.tool.output;
  }
  if (data.event === "PreModel" || data.event === "PostModel")
    payload.invocationNum = data.turnIndex;
  if (data.event === "PostModel") payload.modelOutput = data.lastAssistantMessage;
  if (data.event === "Stop") {
    payload.executionNum = data.stopCount;
    payload.terminationReason = "NO_TOOL_CALL";
    payload.fullyIdle = true;
    payload.continuationActive = data.stopActive ?? false;
    payload.finalModelOutput = data.lastAssistantMessage;
  }
  return protoCompact(payload);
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

function regexMatches(source: string, candidates: string[]): boolean {
  try {
    const pattern = new RegExp(source);
    return candidates.some((candidate) => pattern.test(candidate));
  } catch {
    return false;
  }
}

export function matcherMatches(
  format: HookFormat,
  matcher: string | undefined,
  candidates: string[],
): boolean {
  const trimmed = matcher?.trim();
  if (!trimmed || trimmed === "*") return true;
  if (format === "antigravity")
    return regexMatches(`^(?:${trimmed.replace(/\\\|/g, "|")})$`, candidates);
  const simple = format === "grok" ? /^[A-Za-z0-9_|]+$/ : /^[\w\s,|-]+$/;
  if (simple.test(trimmed)) {
    const names = trimmed
      .split(/[|,]/)
      .map((name) => name.trim())
      .filter(Boolean);
    return candidates.some((candidate) => names.includes(candidate));
  }
  return regexMatches(trimmed, candidates);
}

export function handlerMatches(
  handler: HookHandler,
  data: EventData,
  view: ToolView | undefined,
): boolean {
  if (view) return matcherMatches(handler.format, handler.matcher, view.names);
  const value = eventValue(handler, data);
  return value === undefined || matcherMatches(handler.format, handler.matcher, value);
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
  const subject = pickString(
    view.input,
    "command",
    "CommandLine",
    "file_path",
    "target_file",
    "target_directory",
    "Path",
    "path",
  );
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

function injectedText(steps: unknown): { context: string[]; errors: string[] } {
  const context: string[] = [];
  const errors: string[] = [];
  if (!Array.isArray(steps)) return { context, errors };
  for (const raw of steps) {
    const step = asRecord(raw);
    if (!step) continue;
    const text =
      asString(asRecord(step.systemMessage)?.systemMessage) ??
      asString(step.userMessage) ??
      asString(step.ephemeralMessage);
    if (text) context.push(text);
    const error = asString(asRecord(step.errorMessage)?.userMessage);
    if (error) errors.push(error);
  }
  return { context, errors };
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
    const legacyDeny =
      decision === undefined &&
      (json.allowTool === false || (json.denyReason !== undefined && json.allowTool !== true));
    if (decision === "deny" || decision === "deny_unless_prior_grant" || legacyDeny)
      outcome.block = reason || asString(json.denyReason) || "Blocked by a hook.";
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
    const injected = injectedText(json.injectSteps);
    outcome.context.push(...injected.context);
    if (injected.errors.length) outcome.message = injected.errors.join("\n");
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
