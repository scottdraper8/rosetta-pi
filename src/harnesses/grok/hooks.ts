import { existsSync } from "node:fs";
import { matcherSelects } from "../common/matcher.js";
import type {
  CombinationPolicy,
  EventBinding,
  EventData,
  HookHandler,
  HookProtocol,
  PolicyContext,
  SpawnPlan,
  ToolView,
} from "../types.js";
import { discover, type GrokHandler, handlerData, substitute } from "./discover.js";
import { launchSpelling } from "./paths.js";
import {
  COMBINATION,
  CONTINUATION,
  ENV,
  EVENTS,
  type GrokEvent,
  MATCHERS,
  OUTPUT,
  PAYLOAD,
  SESSION,
  TIMEOUTS,
  TOOLS,
} from "./profile.js";
import { parse } from "./reply.js";
import { cutInput, grokToolViews, toolResult } from "./views.js";

function own(handler: HookHandler): GrokHandler {
  const found = handlerData.get(handler);
  if (!found) throw new Error(`${handler.name} was not discovered by the Grok harness`);
  return found;
}

const BUILTINS = new Set<string>(TOOLS.piBuiltins);

function dispatchFailure(data: EventData): boolean {
  const tool = data.tool;
  if (!tool?.result?.isError) return false;
  return tool.call.mcp !== undefined || !BUILTINS.has(tool.call.name);
}

function cancelReason(data: EventData): string | undefined {
  const cause = data.interrupt?.cause;
  return cause === undefined ? undefined : SESSION.cancelReasons[cause];
}

function binding(event: GrokEvent): EventBinding {
  const { moment, role } = EVENTS[event];
  if (moment === undefined) throw new Error(`Grok ${event} has no Pi moment`);
  return { nativeEvent: event, moment, role };
}

function cutOff(data: EventData): boolean {
  return data.settle?.outcome === "completed" && data.settle.stopReason === SESSION.outputLimitStop;
}

const bindings: EventBinding[] = [
  binding("SessionStart"),
  binding("UserPromptSubmit"),
  binding("PreToolUse"),
  { ...binding("PostToolUse"), when: (data) => !dispatchFailure(data) },
  { ...binding("PostToolUseFailure"), when: dispatchFailure },
  { ...binding("Stop"), when: (data) => data.settle?.outcome === "completed" && !cutOff(data) },
  { ...binding("StopFailure"), when: (data) => data.settle?.outcome === "error" || cutOff(data) },
  { ...binding("StopCancelled"), when: (data) => cancelReason(data) !== undefined },
  binding("PreCompact"),
  binding("PostCompact"),
  binding("SessionEnd"),
  { nativeEvent: "Stop", moment: "session_end", role: "observe" },
];

function errorClass(data: EventData): string {
  if (cutOff(data)) return SESSION.outputLimitClass;
  const status = data.settle?.error?.status;
  const classes = MATCHERS.stopFailureClasses;
  if (status === undefined) return "unknown";
  if ((classes.rateLimit as readonly number[]).includes(status)) return "rate_limit";
  if ((classes.authentication as readonly number[]).includes(status))
    return "authentication_failed";
  if ((classes.invalidRequest as readonly number[]).includes(status)) return "invalid_request";
  if (status >= 500 && status < 600) return "server_error";
  return "unknown";
}

function compactTrigger(data: EventData): string | undefined {
  const reason = data.compaction?.reason;
  return reason === undefined ? undefined : MATCHERS.compactTriggers[reason];
}

function sessionSource(reason: string): string {
  return SESSION.sources[reason] ?? MATCHERS.sessionSources.new;
}

function matcherValue(event: GrokEvent, data: EventData): string | undefined {
  switch (event) {
    case "SessionStart":
      return sessionSource(data.session.startReason);
    case "SessionEnd":
      return SESSION.endReason;
    case "PreCompact":
    case "PostCompact":
      return compactTrigger(data);
    case "StopFailure":
      return errorClass(data);
    case "StopCancelled":
      return cancelReason(data);
    default:
      return undefined;
  }
}

function claudeMcpName(data: EventData): string | undefined {
  const mcp = data.tool?.call.mcp;
  return mcp ? `${TOOLS.claudeMcpPrefix}${mcp.server}${TOOLS.mcpSeparator}${mcp.tool}` : undefined;
}

function selects(
  handler: HookHandler,
  _binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): boolean {
  const event = handler.nativeEvent as GrokEvent;
  const facts = EVENTS[event];
  if (facts.matcher === "ignored") return true;
  const grammar = event === "StopFailure" ? MATCHERS.stopFailure : MATCHERS.standard;
  const matcher = handler.matcher;
  if (facts.matcher === "tool") {
    if (!view) return false;
    const claude = matcher?.includes(TOOLS.claudeMcpPrefix) ? claudeMcpName(data) : undefined;
    if (matcher !== undefined && MATCHERS.singleName.test(matcher))
      return matcherSelects(grammar, matcher, [claude ?? view.name]);
    return matcherSelects(
      grammar,
      matcher,
      claude ? [...view.matchNames, claude] : view.matchNames,
    );
  }
  const value = matcherValue(event, data);
  return matcherSelects(grammar, matcher, value === undefined ? [] : [value]);
}

function recheck(rewriter: HookHandler, handler: HookHandler): boolean {
  return own(handler).managedPolicy && handler.precedence > rewriter.precedence;
}

function policy(binding: EventBinding, _context: PolicyContext): CombinationPolicy {
  const event = binding.nativeEvent as GrokEvent;
  const gate = event === "PreToolUse" || event === "UserPromptSubmit";
  const atEnd = binding.moment === "session_end";
  return {
    execution: atEnd && event !== "SessionEnd" ? "parallel" : "sequential",
    stopOn: gate ? ["block"] : [],
    blockReason: "first",
    rewrite: "highest-precedence",
    chainInput: false,
    chainOutput: false,
    blockDropsContext: gate,
    budgetMs: !atEnd
      ? undefined
      : event === "SessionEnd"
        ? COMBINATION.sessionEndBudgetMs
        : TIMEOUTS.sessionStopBudgetMs,
    ...(event === "PreToolUse" ? { recheck } : {}),
  };
}

function clip(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}${PAYLOAD.clipMarker(text.length - max)}`;
}

function payload(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const event = handler.nativeEvent as GrokEvent;
  const facts = EVENTS[event];
  const root = launchSpelling(data.session.cwd, own(handler).root);
  const atEnd = binding.moment === "session_end";
  const transcript =
    data.session.file && existsSync(data.session.file) ? data.session.file : undefined;
  const mode = event === "SessionStart" ? PAYLOAD.startPermissionMode : PAYLOAD.permissionMode;
  const out: Record<string, unknown> = {
    hookEventName: facts.snake,
    sessionId: data.session.id,
    cwd: data.session.cwd,
    workspaceRoot: root,
    timestamp: new Date().toISOString(),
  };
  const snake: Record<string, unknown> = {
    hook_event_name: event,
    session_id: data.session.id,
  };
  if (transcript) {
    out.transcriptPath = transcript;
    snake.transcript_path = transcript;
  }
  if (facts.promptId && data.prompt && !atEnd) out.promptId = data.prompt.id;
  out.permissionMode = mode;
  snake.permission_mode = mode;
  const call = data.tool?.call;
  const result = data.tool?.result;
  if (facts.matcher === "tool" && view && call) {
    const input = cutInput(call, view.input);
    out.toolName = view.name;
    out.toolUseId = call.callId;
    out.toolInput = input.value;
    snake.tool_name = view.name;
    snake.tool_input = input.value;
    if (event === "PostToolUse" && result) {
      const shown = toolResult(view, call, result, root);
      out.toolResult = shown.value;
      snake.tool_response = shown.value;
      out.toolInputTruncated = input.truncated;
      out.toolResultTruncated = shown.truncated;
    } else out.toolInputTruncated = input.truncated;
    snake.tool_use_id = call.callId;
    if (event === "PreToolUse" && view.resolvedPath !== undefined)
      out.resolvedPath = view.resolvedPath;
  }
  const lastAssistant = clip(
    data.settle?.lastAssistantText ?? data.turnEnd?.lastAssistantText ?? "",
    PAYLOAD.lastAssistantCap,
  );
  switch (event) {
    case "SessionStart":
      out.source = sessionSource(data.session.startReason);
      break;
    case "UserPromptSubmit":
      out.prompt = data.prompt?.text ?? "";
      break;
    case "PostToolUse":
      if (result?.durationMs !== undefined) {
        out.durationMs = result.durationMs;
        snake.duration_ms = result.durationMs;
      }
      out.isBackgrounded = false;
      break;
    case "PostToolUseFailure":
      out.error = result?.text ?? "";
      out.isInterrupt = false;
      snake.is_interrupt = false;
      if (result?.durationMs !== undefined) {
        out.durationMs = result.durationMs;
        snake.duration_ms = result.durationMs;
      }
      break;
    case "Stop":
      out.reason = atEnd ? SESSION.sessionStopReason : SESSION.stopReason;
      out.stopHookActive = atEnd ? false : (data.stop?.active ?? false);
      snake.stop_hook_active = out.stopHookActive;
      if (!atEnd) {
        out.lastAssistantMessage = lastAssistant;
        out.backgroundTasks = [];
        out.sessionCrons = [];
        snake.last_assistant_message = lastAssistant;
      }
      break;
    case "StopFailure": {
      const details = data.settle?.error?.message;
      out.error = errorClass(data);
      if (details) {
        out.errorDetails = clip(details, PAYLOAD.errorDetailsCap);
        snake.error_details = out.errorDetails;
      }
      out.lastAssistantMessage = lastAssistant;
      snake.last_assistant_message = lastAssistant;
      break;
    }
    case "StopCancelled": {
      const cause = data.interrupt?.cause;
      const by = data.interrupt?.by;
      out.reason = cancelReason(data);
      if (cause) out.cancelledBy = SESSION.cancelledBy[cause];
      if (by && by.handler.harness === handler.harness)
        out.reasonDetails = clip(
          `${handlerData.get(by.handler)?.runName || by.handler.name}: ${by.reason}`,
          PAYLOAD.errorDetailsCap,
        );
      if (lastAssistant) {
        out.lastAssistantMessage = lastAssistant;
        snake.last_assistant_message = lastAssistant;
      }
      break;
    }
    case "PreCompact":
    case "PostCompact":
      out.source = compactTrigger(data);
      break;
    case "SessionEnd":
      out.reason = SESSION.endReason;
      break;
  }
  return { ...out, ...snake };
}

function runnerVariables(handler: HookHandler, data: EventData): Record<string, string> {
  const found = own(handler);
  return {
    [ENV.event]: EVENTS[found.event].snake,
    [ENV.name]: found.runName || handler.name,
    [ENV.sessionId]: data.session.id,
    [ENV.workspaceRoot]: launchSpelling(data.session.cwd, found.root),
    [ENV.projectDir]: found.root,
  };
}

function env(handler: HookHandler, data: EventData) {
  const set: Record<string, string> = {
    ...own(handler).env,
    ...runnerVariables(handler, data),
    ...(process.platform === "win32" ? ENV.win32 : {}),
  };
  return { set, unset: [...ENV.removed] };
}

function spawn(
  handler: HookHandler,
  data: EventData,
  environment: Readonly<Record<string, string | undefined>>,
): SpawnPlan {
  const found = own(handler);
  const launch = (file: string, args: readonly string[]): SpawnPlan =>
    found.via
      ? { kind: "exec", file: found.via[0] as string, args: [...found.via.slice(1), file, ...args] }
      : { kind: "exec", file, args };
  if (found.args && found.file) {
    const allowed = new Set([...Object.keys(found.env), ...ENV.reserved]);
    const runner = runnerVariables(handler, data);
    const lookup = (name: string) =>
      allowed.has(name) ? (runner[name] ?? found.env[name] ?? environment[name]) : undefined;
    return launch(
      found.file,
      found.args.map((arg) => substitute(arg, lookup)),
    );
  }
  if (found.file) return launch(found.file, []);
  return { kind: "shell", shell: ENV.shell, shellArgs: ENV.shellArgs, command: found.command };
}

export const grokHooks: HookProtocol = {
  rediscover: "session",
  discover,
  bindings,
  toolViews: grokToolViews,
  selects,
  dedupeKey: (handler) => own(handler).key,
  policy,
  payload,
  stdin: (value) => `${JSON.stringify(value)}\n`,
  cwd: (handler) => own(handler).root,
  env,
  spawn,
  outputLimitBytes: OUTPUT.outputLimitBytes,
  asyncConcurrency: undefined,
  parse,
  continuation: () => ({
    max: CONTINUATION.max,
    reset: CONTINUATION.reset,
    consultAtCap: CONTINUATION.consultAtCap,
  }),
  haltedCallText: OUTPUT.haltedCall,
  stopFeedback: OUTPUT.stopFeedback,
  rewriteRefusal: OUTPUT.rewriteRefusal,
  sessionSource,
  endReason: () => SESSION.endReason,
};
