import type {
  ExtensionAPI,
  ExtensionContext,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { asRecord, displayPath, findRepoRoot, previewLine, realOrResolved } from "../shared.js";
import { discoverHooks, FORMAT_LABELS, type HookEvent, type HookHandler } from "./config.js";
import {
  applyUpdatedInput,
  buildPayload,
  conditionMatches,
  defaultTimeout,
  type EventData,
  type HookOutcome,
  handlerMatches,
  parseOutcome,
  type ToolView,
  toolViews,
} from "./protocol.js";
import { execHook, hookCwd, hookEnv, resolvedCommand } from "./run.js";

const SECTION = "rosetta-hooks";
const MAX_STOP_CONTINUATIONS = 8;
const SESSION_END_LIMIT = 3;

const SESSION_SOURCES: Record<SessionStartEvent["reason"], string> = {
  startup: "startup",
  reload: "resume",
  new: "clear",
  resume: "resume",
  fork: "fork",
};

const END_REASONS: Record<string, string> = {
  quit: "prompt_input_exit",
  new: "clear",
  resume: "resume",
};

function runnable(handler: HookHandler): boolean {
  return handler.event !== undefined && handler.type === "command" && Boolean(handler.command);
}

function dedupeKey(handler: HookHandler): string {
  return JSON.stringify([resolvedCommand(handler), handler.args ?? null]);
}

function label(handler: HookHandler): string {
  return `${FORMAT_LABELS[handler.format]} ${handler.nativeEvent} hook`;
}

function textOf(content: readonly unknown[]): string {
  return content
    .flatMap((part) => {
      const record = asRecord(part);
      return record?.type === "text" && typeof record.text === "string" ? [record.text] : [];
    })
    .join("\n");
}

function lastAssistantText(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = asRecord(messages[i]);
    if (message?.role !== "assistant") continue;
    const content = message.content;
    return typeof content === "string" ? content : Array.isArray(content) ? textOf(content) : "";
  }
  return "";
}

export function hookReport(cwd: string, includeProject: boolean): string[] {
  const handlers = discoverHooks(cwd, includeProject);
  const lines = ["**Hooks**"];
  if (handlers.length === 0) return [...lines, "- none"];
  const seen = new Set<string>();
  for (const handler of handlers) {
    const matcher = handler.matcher?.trim() ? ` [${handler.matcher}]` : "";
    const what = handler.command ? previewLine(handler.command, 60) : `${handler.type} hook`;
    let note = "";
    if (handler.event === undefined) note = " (not run: Pi has no matching event)";
    else if (handler.type !== "command")
      note = ` (not run: ${handler.type} hooks are not supported)`;
    else if (!handler.command) note = " (not run: no command)";
    else {
      const key = `${handler.event}\0${dedupeKey(handler)}`;
      if (seen.has(key)) note = " (same command as an earlier hook for this event; runs once)";
      seen.add(key);
    }
    lines.push(
      `- ${FORMAT_LABELS[handler.format]} ${handler.nativeEvent}${matcher}: ${what} (${displayPath(handler.source)})${note}`,
    );
  }
  return lines;
}

function trusted(ctx: ExtensionContext): boolean {
  try {
    return ctx.isProjectTrusted();
  } catch {
    return false;
  }
}

export function registerHooks(pi: ExtensionAPI): void {
  let handlers: HookHandler[] = [];
  let sessionContext: string[] = [];
  let promptContext: string[] = [];
  const toolContext = new Map<string, string[]>();
  const reported = new Set<string>();
  let stopContinuations = 0;
  let turnCounter = 0;
  let turnIndex = 0;
  let lastUserInput = "";

  const load = (ctx: ExtensionContext) => {
    handlers = discoverHooks(ctx.cwd, trusted(ctx)).filter(runnable);
  };

  const has = (...events: HookEvent[]) =>
    handlers.some((handler) => handler.event !== undefined && events.includes(handler.event));

  const notify = (ctx: ExtensionContext, message: string, level: "info" | "warning" | "error") => {
    if (ctx.hasUI) ctx.ui.notify(message, level);
  };

  const reportFailure = (ctx: ExtensionContext, handler: HookHandler, failure: string) => {
    const key = `${handler.source}\0${handler.nativeEvent}\0${dedupeKey(handler)}`;
    if (reported.has(key)) return;
    reported.add(key);
    notify(ctx, `${label(handler)} failed: ${failure}`, "warning");
  };

  const base = (ctx: ExtensionContext, event: HookEvent): EventData => ({
    event,
    sessionId: ctx.sessionManager.getSessionId(),
    transcriptPath: ctx.sessionManager.getSessionFile(),
    cwd: ctx.cwd,
    root: findRepoRoot(ctx.cwd) ?? realOrResolved(ctx.cwd),
    model: ctx.model?.id,
    turnId: `turn-${turnCounter}`,
    turnIndex,
    lastUserInput,
  });

  const dispatch = async (
    ctx: ExtensionContext,
    data: EventData,
    accept: (handler: HookHandler) => boolean,
  ): Promise<HookOutcome[]> => {
    const seen = new Set<string>();
    const selected: Array<{ handler: HookHandler; view: ToolView | undefined }> = [];
    for (const handler of handlers) {
      if (!accept(handler)) continue;
      const views: Array<ToolView | undefined> = data.tool
        ? toolViews(handler.format, data.tool.piName, data.tool.input)
        : [undefined];
      for (const view of views) {
        if (!handlerMatches(handler, data, view)) continue;
        if (handler.condition && view && !conditionMatches(handler.condition, view)) continue;
        const key = `${dedupeKey(handler)}\0${view?.part ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        selected.push({ handler, view });
      }
    }
    const outcomes = await Promise.all(
      selected.map(async ({ handler, view }) => {
        let seconds = handler.timeout ?? defaultTimeout(handler.format, data.event);
        if (data.event === "SessionEnd") seconds = Math.min(seconds, SESSION_END_LIMIT);
        const run = execHook(handler, buildPayload(handler, data, view), {
          cwd: hookCwd(handler, data),
          env: hookEnv(handler, data),
          timeoutMs: Math.max(0.1, seconds) * 1000,
        });
        if (handler.async) return undefined;
        const outcome: HookOutcome = { ...parseOutcome(handler, data.event, await run), view };
        if (outcome.failure) reportFailure(ctx, handler, outcome.failure);
        if (outcome.message) notify(ctx, `${label(handler)}: ${outcome.message}`, "warning");
        return outcome;
      }),
    );
    return outcomes.filter((outcome): outcome is HookOutcome => outcome !== undefined);
  };

  const observe = (ctx: ExtensionContext, data: EventData) => {
    if (!has(data.event)) return;
    void dispatch(ctx, data, (handler) => handler.event === data.event).catch(() => {});
  };

  pi.on("session_start", async (event, ctx) => {
    load(ctx);
    sessionContext = [];
    promptContext = [];
    toolContext.clear();
    reported.clear();
    stopContinuations = 0;
    if (!has("SessionStart")) return;
    const outcomes = await dispatch(
      ctx,
      { ...base(ctx, "SessionStart"), source: SESSION_SOURCES[event.reason] ?? "startup" },
      (handler) => handler.event === "SessionStart",
    );
    sessionContext = outcomes.flatMap((outcome) => outcome.context);
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return;
    promptContext = [];
    turnCounter += 1;
    lastUserInput = event.text;
    if (!has("UserPromptSubmit")) return;
    const outcomes = await dispatch(
      ctx,
      { ...base(ctx, "UserPromptSubmit"), prompt: event.text },
      (handler) => handler.event === "UserPromptSubmit",
    );
    const blocked = outcomes.find(
      (outcome) => outcome.block !== undefined || outcome.halt !== undefined,
    );
    if (blocked) {
      notify(
        ctx,
        `${label(blocked.handler)} blocked the prompt: ${blocked.block ?? blocked.halt}`,
        "warning",
      );
      return { action: "handled" as const };
    }
    promptContext.push(...outcomes.flatMap((outcome) => outcome.context));
    return undefined;
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType === "user") {
      stopContinuations = 0;
      load(ctx);
    }
    const sections = event.systemPromptOptions.sections ?? {};
    event.systemPromptOptions.sections = sections;
    if (sessionContext.length)
      sections[SECTION] = ["Context from session start hooks:", ...sessionContext].join("\n\n");
    else delete sections[SECTION];
    if (promptContext.length === 0) return undefined;
    const content = promptContext.join("\n\n");
    promptContext = [];
    return { message: { customType: "rosetta-hook-context", content, display: false } };
  });

  pi.on("turn_start", (event, ctx) => {
    turnIndex = event.turnIndex;
    observe(ctx, base(ctx, "PreModel"));
  });

  pi.on("turn_end", (event, ctx) => {
    turnIndex = event.turnIndex;
    observe(ctx, {
      ...base(ctx, "PostModel"),
      lastAssistantMessage: lastAssistantText([event.message]),
    });
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!has("PreToolUse")) return undefined;
    const input = event.input as Record<string, unknown>;
    const outcomes = await dispatch(
      ctx,
      { ...base(ctx, "PreToolUse"), tool: { piName: event.toolName, id: event.toolCallId, input } },
      (handler) => handler.event === "PreToolUse",
    );
    const denied = outcomes.flatMap((outcome) =>
      outcome.block !== undefined ? [outcome.block] : [],
    );
    if (denied.length) return { block: true, reason: denied.join("\n") };
    const asked = outcomes.flatMap((outcome) => (outcome.ask !== undefined ? [outcome.ask] : []));
    if (asked.length) {
      const reason = asked.join("\n");
      const allowed = ctx.hasUI ? await ctx.ui.confirm(`Allow ${event.toolName}?`, reason) : false;
      if (!allowed)
        return { block: true, reason: ctx.hasUI ? `The user declined: ${reason}` : reason };
    }
    for (const outcome of outcomes) {
      if (outcome.updatedInput === undefined) continue;
      if (!outcome.view) continue;
      const problem = applyUpdatedInput(
        outcome.view,
        event.toolName,
        input,
        outcome.updatedInput,
        outcome.mergeInput,
      );
      if (problem) reportFailure(ctx, outcome.handler, problem);
    }
    const context = outcomes.flatMap((outcome) =>
      outcome.context.map((text) => `[${label(outcome.handler)}] ${text}`),
    );
    if (context.length) toolContext.set(event.toolCallId, context);
    return undefined;
  });

  pi.on("tool_result", async (event, ctx) => {
    const notes = toolContext.get(event.toolCallId) ?? [];
    toolContext.delete(event.toolCallId);
    let outcomes: HookOutcome[] = [];
    if (has("PostToolUse", "PostToolUseFailure")) {
      const failed = event.isError;
      outcomes = await dispatch(
        ctx,
        {
          ...base(ctx, "PostToolUse"),
          tool: {
            piName: event.toolName,
            id: event.toolCallId,
            input: event.input,
            output: textOf(event.content),
            isError: failed,
          },
        },
        (handler) =>
          handler.event === "PostToolUse"
            ? handler.format === "codex" || handler.format === "antigravity" || !failed
            : handler.event === "PostToolUseFailure" && failed,
      );
    }
    for (const outcome of outcomes) {
      if (outcome.block !== undefined) notes.push(`[${label(outcome.handler)}] ${outcome.block}`);
      for (const text of outcome.context) notes.push(`[${label(outcome.handler)}] ${text}`);
    }
    const halted = outcomes.find((outcome) => outcome.halt !== undefined);
    if (halted) {
      notify(ctx, `${label(halted.handler)} stopped the agent: ${halted.halt}`, "warning");
      ctx.abort();
    }
    const replacement = outcomes.findLast(
      (outcome) => outcome.replaceOutput !== undefined,
    )?.replaceOutput;
    if (replacement === undefined && notes.length === 0) return undefined;
    const content =
      replacement === undefined
        ? [...event.content]
        : [{ type: "text" as const, text: replacement }];
    if (notes.length) content.push({ type: "text" as const, text: notes.join("\n\n") });
    return {
      content,
      ...(replacement === undefined && event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    };
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    const lastAssistantMessage = lastAssistantText(event.context.llmMessages);
    if (event.outcome === "error") {
      observe(ctx, { ...base(ctx, "StopFailure"), lastAssistantMessage });
      return undefined;
    }
    if (event.outcome !== "completed" || !has("Stop")) return undefined;
    if (stopContinuations >= MAX_STOP_CONTINUATIONS) return undefined;
    const outcomes = await dispatch(
      ctx,
      {
        ...base(ctx, "Stop"),
        stopActive: stopContinuations > 0,
        stopCount: stopContinuations,
        lastAssistantMessage,
      },
      (handler) => handler.event === "Stop",
    );
    if (outcomes.some((outcome) => outcome.halt !== undefined)) return undefined;
    const reasons = outcomes.flatMap((outcome) =>
      outcome.block !== undefined ? [`[${label(outcome.handler)}] ${outcome.block}`] : [],
    );
    if (reasons.length === 0) return undefined;
    stopContinuations += 1;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message" as const,
          customType: "rosetta-hook-stop",
          content: [
            "A Stop hook the user configured kept this turn going. Act on its feedback before you finish:",
            ...reasons,
          ].join("\n\n"),
          display: true,
        },
      ],
      continue: true,
    };
  });

  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted) observe(ctx, base(ctx, "Interrupt"));
  });

  pi.on("session_before_compact", async (event, ctx) => {
    if (!has("PreCompact")) return undefined;
    const outcomes = await dispatch(
      ctx,
      {
        ...base(ctx, "PreCompact"),
        trigger: event.reason === "manual" ? "manual" : "auto",
        customInstructions: event.customInstructions,
      },
      (handler) => handler.event === "PreCompact",
    );
    if (event.reason === "overflow") return undefined;
    const stop = outcomes.find(
      (outcome) => outcome.block !== undefined || outcome.halt !== undefined,
    );
    if (!stop) return undefined;
    notify(
      ctx,
      `${label(stop.handler)} cancelled compaction: ${stop.block ?? stop.halt}`,
      "warning",
    );
    return { cancel: true };
  });

  pi.on("session_compact", (event, ctx) => {
    observe(ctx, {
      ...base(ctx, "PostCompact"),
      trigger: event.reason === "manual" ? "manual" : "auto",
    });
  });

  pi.on("session_shutdown", async (event, ctx) => {
    if (!has("SessionEnd")) return;
    await dispatch(
      ctx,
      { ...base(ctx, "SessionEnd"), reason: END_REASONS[event.reason] ?? "other" },
      (handler) => handler.event === "SessionEnd",
    );
  });
}
