import { randomUUID } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRecord, realOrResolved } from "../../shared.js";
import { matcherSelects } from "../common/matcher.js";
import { capText, type HookReply, type ReplyRules, readReply } from "../common/output.js";
import { privateSessionDir } from "../common/private-dir.js";
import { envNumber } from "../common/values.js";
import type {
  CombinationPolicy,
  Diagnostic,
  DiscoveryContext,
  EventBinding,
  EventData,
  ExecResult,
  HookDiscovery,
  HookDiscoveryContext,
  HookHandler,
  HookOutcome,
  HookProtocol,
  PolicyContext,
  Scope,
  SpawnPlan,
  ToolView,
} from "../types.js";
import { conditionMatches } from "./condition.js";
import {
  ASYNC_START,
  type ClaudeEvent,
  COMPACT_SESSION_START,
  COMPACT_TRIGGERS,
  CONTINUATION,
  DECLINED,
  END_REASONS,
  ENV,
  EVENTS,
  FIELDS,
  HANDLER,
  INTERRUPT,
  MATCHERS,
  NARROW_MATCHER,
  OUTPUT,
  PAYLOAD,
  REPLY,
  SESSION_SOURCES,
  SETTINGS,
  type SettingsLayer,
  SPAWN,
  STANDARD_MATCHER,
  STOP_FAILURE,
  TIMEOUTS,
  UNBOUND_EVENTS,
  WORDING,
} from "./profile.js";
import {
  claudeHome,
  resolvedBoolean,
  type SettingsFile,
  settingsFiles,
  settingsPaths,
} from "./settings.js";
import { claudeToolViews, failureText, replacementText, toolResponse } from "./views.js";

interface ClaudeHandler {
  event: ClaudeEvent;
  command: string;
  homeDir: string;
  condition: string | undefined;
  args: readonly string[] | undefined;
  shell: "bash" | "powershell" | undefined;
  settingsAnchor: string;
  platform: NodeJS.Platform;
  withoutGitBash: boolean;
}

const handlerData = new WeakMap<HookHandler, ClaudeHandler>();

const LAYER_SCOPE: Readonly<Record<SettingsLayer, Scope>> = {
  managed: "managed",
  user: "user",
  project: "project",
  local: "project",
};

const LAYER_PRECEDENCE: Readonly<Record<SettingsLayer, number>> = {
  managed: 4,
  local: 3,
  project: 2,
  user: 1,
};

function isClaudeEvent(name: string): name is ClaudeEvent {
  return Object.hasOwn(EVENTS, name);
}

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "claude", kind, path, subject, message };
}

function placeholders(text: string, projectDir: string): string {
  let out = text;
  for (const name of HANDLER.placeholders) out = out.split(`\${${name}}`).join(projectDir);
  return out;
}

function disabledLayers(files: readonly SettingsFile[]): {
  layers: ReadonlySet<SettingsLayer>;
  reason: string;
} {
  const managed = files.filter((file) => file.layer === "managed");
  if (resolvedBoolean(managed, SETTINGS.allowManagedHooksOnly)?.value === true)
    return {
      layers: new Set(["user", "project", "local"]),
      reason: "managed settings set allowManagedHooksOnly",
    };
  const resolved = resolvedBoolean(files, SETTINGS.disableAllHooks);
  if (resolved?.value !== true) return { layers: new Set(), reason: "" };
  if (resolved.layer === "managed")
    return {
      layers: new Set(["managed", "user", "project", "local"]),
      reason: "managed settings set disableAllHooks",
    };
  return {
    layers: new Set(["user", "project", "local"]),
    reason: `${resolved.layer} settings set disableAllHooks (managed hooks still run)`,
  };
}

function timeoutMs(
  event: ClaudeEvent,
  seconds: number | undefined,
  async: boolean,
  env: Readonly<Record<string, string | undefined>>,
): number | undefined {
  if (async) return undefined;
  if (event === "SessionEnd") {
    const override = envNumber(env, TIMEOUTS.sessionEndEnv);
    if (seconds !== undefined) return Math.min(seconds * 1000, TIMEOUTS.sessionEndMaxMs);
    return override !== undefined && override > 0 ? override : TIMEOUTS.sessionEndBudgetMs;
  }
  return (seconds ?? TIMEOUTS.perEventSeconds[event] ?? TIMEOUTS.defaultSeconds) * 1000;
}

function discover(ctx: HookDiscoveryContext): HookDiscovery {
  const files = settingsFiles(ctx);
  const handlers: HookHandler[] = [];
  const diagnostics: Diagnostic[] = [
    diagnostic("unsupported", undefined, "plugins", DECLINED.plugins),
  ];
  const { layers: disabled, reason: disabledReason } = disabledLayers(files);
  const launchCwd = realOrResolved(ctx.cwd);
  const home = claudeHome(ctx).path;
  const gitBashMissing =
    ctx.platform === "win32" && !existsSync(ctx.env[ENV.gitBashPath] || ENV.gitBashDefault);
  let count = 0;
  for (const file of files) {
    if (file.error) {
      diagnostics.push(diagnostic("invalid", file.path, undefined, file.error));
      continue;
    }
    const hooks = file.data?.[SETTINGS.hooksKey];
    if (hooks === undefined) continue;
    const events = asRecord(hooks);
    if (!events) {
      diagnostics.push(diagnostic("invalid", file.path, "hooks", "hooks is not an object"));
      continue;
    }
    for (const [event, groups] of Object.entries(events)) {
      if (!isClaudeEvent(event)) {
        const known = (UNBOUND_EVENTS.names as readonly string[]).includes(event);
        diagnostics.push(
          diagnostic(
            known ? "unsupported" : "invalid",
            file.path,
            event,
            known
              ? `${event} has no Pi equivalent; its hooks do not run`
              : `${event} is not a Claude Code hook event`,
          ),
        );
        continue;
      }
      if (!Array.isArray(groups)) {
        diagnostics.push(diagnostic("invalid", file.path, event, `${event} is not a list`));
        continue;
      }
      for (const [groupIndex, rawGroup] of groups.entries()) {
        const where = `${event}[${groupIndex}]`;
        const group = asRecord(rawGroup);
        if (!group || !Array.isArray(group.hooks)) {
          const flat = group && (group.command !== undefined || group.type !== undefined);
          diagnostics.push(
            diagnostic(
              "invalid",
              file.path,
              where,
              flat
                ? "a handler must sit in a group's hooks list; Claude Code has no flat form"
                : "a matcher group needs a hooks list",
            ),
          );
          continue;
        }
        if (group.matcher !== undefined && typeof group.matcher !== "string") {
          diagnostics.push(diagnostic("invalid", file.path, where, "matcher is not a string"));
          continue;
        }
        const matcher = group.matcher as string | undefined;
        for (const [handlerIndex, rawHandler] of group.hooks.entries()) {
          const subject = `${where}.hooks[${handlerIndex}]`;
          const handler = asRecord(rawHandler);
          const problem = (message: string, kind: Diagnostic["kind"] = "invalid") =>
            diagnostics.push(diagnostic(kind, file.path, subject, message));
          if (!handler) {
            problem("handler is not an object");
            continue;
          }
          const keys = HANDLER.keys;
          const type = handler[keys.type];
          if (type === undefined) {
            problem("type is required");
            continue;
          }
          const failClosed =
            handler[keys.onFailure] === HANDLER.failClosedValue &&
            !(HANDLER.onFailureIgnored as readonly string[]).includes(event) &&
            !(REPLY.ignored as readonly string[]).includes(event);
          if (type !== HANDLER.runnableType) {
            if (!(HANDLER.otherTypes as readonly unknown[]).includes(type)) {
              problem(`unknown handler type ${JSON.stringify(type)}`);
              continue;
            }
            const condition = handler[keys.if];
            const gates =
              failClosed &&
              (HANDLER.failClosedTypes as readonly unknown[]).includes(type) &&
              !disabled.has(file.layer) &&
              (condition === undefined || typeof condition === "string");
            problem(
              gates
                ? `${String(type)} hooks are not run, and with onFailure: block every ${event} it selects is blocked`
                : `${String(type)} hooks are not run`,
              "unsupported",
            );
            if (!gates) continue;
            const reason = `rosetta does not run ${String(type)} hooks`;
            const entry: HookHandler = {
              harness: "claude",
              name: `${file.layer}:${subject}#${++count}`,
              source: file.path,
              scope: LAYER_SCOPE[file.layer],
              nativeEvent: event,
              matcher,
              type: String(type),
              command: `${String(type)} hook`,
              identity: JSON.stringify(rawHandler),
              timeoutMs: undefined,
              execution: "sync",
              failClosed,
              folderTrust: ctx.interactive ? "required" : "not-required",
              precedence: LAYER_PRECEDENCE[file.layer],
              unsupported: reason,
            };
            handlerData.set(entry, {
              event,
              command: "",
              homeDir: ctx.homeDir,
              condition: condition as string | undefined,
              args: undefined,
              shell: undefined,
              settingsAnchor: file.layer === "user" ? home : launchCwd,
              platform: ctx.platform,
              withoutGitBash: false,
            });
            handlers.push(entry);
            continue;
          }
          const command = handler[keys.command];
          if (typeof command !== "string" || !command.trim()) {
            problem("command is missing or empty");
            continue;
          }
          const rawArgs = handler[keys.args];
          if (
            rawArgs !== undefined &&
            (!Array.isArray(rawArgs) || rawArgs.some((arg) => typeof arg !== "string"))
          ) {
            problem("args is not a list of strings");
            continue;
          }
          const shell = handler[keys.shell];
          if (shell !== undefined && !(HANDLER.shells as readonly unknown[]).includes(shell)) {
            problem(`shell must be one of ${HANDLER.shells.join(", ")}`);
            continue;
          }
          const timeout = handler[keys.timeout];
          if (timeout !== undefined && (typeof timeout !== "number" || !(timeout > 0))) {
            problem("timeout is not a positive number of seconds");
            continue;
          }
          const condition = handler[keys.if];
          if (condition !== undefined && typeof condition !== "string") {
            problem("if is not a string");
            continue;
          }
          if (disabled.has(file.layer)) {
            problem(`not run: ${disabledReason}`, "disabled");
            continue;
          }
          if (condition !== undefined && !(HANDLER.ifEvents as readonly string[]).includes(event))
            problem(
              `if is evaluated only on tool events, so this ${event} hook never runs`,
              "skipped",
            );
          const asyncIgnored = (HANDLER.asyncIgnored as readonly string[]).includes(event);
          const rewake = handler[keys.asyncRewake] === true;
          const async = !asyncIgnored && (handler[keys.async] === true || rewake);
          if (rewake && !asyncIgnored)
            problem(
              "asyncRewake runs as a plain async hook; Pi is not woken on exit 2",
              "unsupported",
            );
          const statusMessage = handler[keys.statusMessage];
          if (statusMessage !== undefined && typeof statusMessage !== "string") {
            problem("statusMessage is not a string");
            continue;
          }
          const args = rawArgs as string[] | undefined;
          const withoutGitBash =
            gitBashMissing &&
            args === undefined &&
            handler[keys.onFailure] === undefined &&
            (HANDLER.withoutGitBash.events as readonly string[]).includes(event);
          const identity = args
            ? JSON.stringify([
                placeholders(command, launchCwd),
                ...args.map((arg) => placeholders(arg, launchCwd)),
              ])
            : command;
          const entry: HookHandler = {
            harness: "claude",
            name: `${file.layer}:${subject}#${++count}`,
            source: file.path,
            scope: LAYER_SCOPE[file.layer],
            nativeEvent: event,
            matcher,
            type: HANDLER.runnableType,
            command: args ? [command, ...args].join(" ") : command,
            identity,
            timeoutMs: timeoutMs(event, timeout as number | undefined, async, ctx.env),
            execution: async ? "async" : "sync",
            failClosed: failClosed || withoutGitBash,
            folderTrust: ctx.interactive ? "required" : "not-required",
            precedence: LAYER_PRECEDENCE[file.layer],
            unsupported: undefined,
            ...(statusMessage ? { statusMessage } : {}),
          };
          handlerData.set(entry, {
            event,
            command,
            homeDir: ctx.homeDir,
            condition: condition as string | undefined,
            args,
            shell: shell as ClaudeHandler["shell"],
            settingsAnchor: file.layer === "user" ? home : launchCwd,
            platform: ctx.platform,
            withoutGitBash,
          });
          handlers.push(entry);
        }
      }
    }
  }
  if (handlers.some((handler) => handler.nativeEvent === "SessionStart"))
    diagnostics.push(
      diagnostic(
        "unsupported",
        undefined,
        ENV.envFile,
        `${ENV.envFile} is provided to SessionStart hooks, but what they write to it is not applied to later commands`,
      ),
    );
  return { handlers, diagnostics };
}

function configStamp(ctx: DiscoveryContext): string {
  return settingsPaths(ctx)
    .map((path) => {
      try {
        const stat = statSync(path);
        return `${path}\0${stat.mtimeMs}\0${stat.size}`;
      } catch {
        return `${path}\0-`;
      }
    })
    .join("\n");
}

function effortLevel(data: EventData): string | undefined {
  const levels: readonly string[] = PAYLOAD.effortLevels;
  const reported = data.reasoning?.providerLevel;
  if (reported !== undefined && levels.includes(reported)) return reported;
  const sent = data.reasoning?.anthropicEffort;
  return sent !== undefined && levels.includes(sent) ? sent : undefined;
}

function cutOff(data: EventData): boolean {
  return (
    data.settle?.outcome === "completed" && data.settle.stopReason === STOP_FAILURE.outputLimitStop
  );
}

function stopFailureType(data: EventData): string {
  if (cutOff(data)) return STOP_FAILURE.outputLimit;
  const error = data.settle?.error;
  const byType = error?.type !== undefined ? STOP_FAILURE.byErrorType[error.type] : undefined;
  const byStatus = error?.status !== undefined ? STOP_FAILURE.byStatus[error.status] : undefined;
  return byType ?? byStatus ?? STOP_FAILURE.fallback;
}

function sessionSource(reason: keyof typeof SESSION_SOURCES.map): string {
  return SESSION_SOURCES.map[reason];
}

function startSource(binding: EventBinding, data: EventData): string {
  return sessionSource(
    binding.moment === COMPACT_SESSION_START.moment ? "compact" : data.session.startReason,
  );
}

function interruptFacts(data: EventData): { source: string; reason: string } | undefined {
  const cause = data.interrupt?.cause;
  return cause === undefined ? undefined : INTERRUPT.causes[cause];
}

function compactTrigger(data: EventData): string | undefined {
  const reason = data.compaction?.reason;
  return reason === undefined ? undefined : COMPACT_TRIGGERS.map[reason];
}

function endReason(data: EventData): string {
  const reason = data.sessionEnd?.reason;
  if (reason === undefined) return END_REASONS.fallback;
  return reason === "quit" && data.session.mode === "print"
    ? END_REASONS.printQuit
    : END_REASONS.map[reason];
}

function matcherCandidates(
  event: ClaudeEvent,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): readonly string[] | undefined {
  switch (EVENTS[event].matcher) {
    case "tool":
      return view?.matchNames ?? [];
    case "source":
      return event === "SessionStart"
        ? [startSource(binding, data)]
        : [interruptFacts(data)?.source ?? ""];
    case "reason":
      return [data.sessionEnd ? endReason(data) : ""];
    case "trigger":
      return [compactTrigger(data) ?? ""];
    case "error":
      return [stopFailureType(data)];
    case "none":
      return undefined;
  }
}

function selects(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): boolean {
  const own = handlerData.get(handler);
  if (!own) return false;
  if (own.condition !== undefined) {
    if (!(HANDLER.ifEvents as readonly string[]).includes(own.event) || !view) return false;
    if (
      !conditionMatches(own.condition, view, {
        cwd: data.session.cwd,
        homeDir: own.homeDir,
        settingsAnchor: own.settingsAnchor,
        platform: own.platform,
      })
    )
      return false;
  }
  const candidates = matcherCandidates(own.event, binding, data, view);
  if (candidates === undefined) return true;
  const grammar = (MATCHERS.narrowEvents as readonly string[]).includes(own.event)
    ? NARROW_MATCHER
    : STANDARD_MATCHER;
  return matcherSelects(grammar, handler.matcher, candidates);
}

function sessionEndBudget(context: PolicyContext): number {
  const override = envNumber(context.env, TIMEOUTS.sessionEndEnv);
  if (override !== undefined && override > 0) return override;
  const timeouts = context.handlers.flatMap((handler) =>
    handler.timeoutMs === undefined ? [] : [handler.timeoutMs],
  );
  return Math.min(Math.max(TIMEOUTS.sessionEndBudgetMs, ...timeouts), TIMEOUTS.sessionEndMaxMs);
}

function policy(binding: EventBinding, context: PolicyContext): CombinationPolicy {
  return {
    execution: "parallel",
    stopOn: [],
    blockReason: "first",
    rewrite: "last-in-order",
    chainInput: false,
    chainOutput: false,
    blockDropsContext: false,
    budgetMs: binding.nativeEvent === "SessionEnd" ? sessionEndBudget(context) : undefined,
  };
}

function payload(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
): Record<string, unknown> {
  const event = handler.nativeEvent as ClaudeEvent;
  const out: Record<string, unknown> = { session_id: data.session.id };
  if (data.session.file) out.transcript_path = data.session.file;
  out.cwd = data.session.cwd;
  if (data.prompt) out.prompt_id = data.prompt.id;
  if (EVENTS[event].permissionMode) out.permission_mode = PAYLOAD.permissionMode;
  const effort = EVENTS[event].effort ? effortLevel(data) : undefined;
  if (effort !== undefined) out.effort = { level: effort };
  if (EVENTS[event].model && data.model) out.model = data.model;
  if (EVENTS[event].contextWindow && data.contextWindow !== undefined)
    out.context_window = { context_window_size: data.contextWindow };
  out.hook_event_name = event;
  const call = data.tool?.call;
  const result = data.tool?.result;
  const toolFields = (response: boolean) => {
    if (!view || !call) return;
    out.tool_name = view.name;
    out.tool_input = view.input;
    if (response && result) out.tool_response = toolResponse(view, call, result, data.session.cwd);
    out.tool_use_id = call.callId;
  };
  const mcpServer = () => {
    if (call?.mcp) out.mcp_server = { name: call.mcp.server, source: PAYLOAD.mcpSource };
  };
  switch (event) {
    case "SessionStart":
      out.source = startSource(binding, data);
      break;
    case "UserPromptSubmit":
      out.prompt = data.prompt?.text ?? "";
      break;
    case "PreToolUse":
      toolFields(false);
      mcpServer();
      break;
    case "PostToolUse":
      toolFields(true);
      if (result?.durationMs !== undefined) out.duration_ms = result.durationMs;
      mcpServer();
      break;
    case "PostToolUseFailure":
      toolFields(false);
      out.error = result ? failureText(view, result) : "";
      out.is_interrupt = result?.abortedBy !== undefined;
      if (result?.durationMs !== undefined) out.duration_ms = result.durationMs;
      mcpServer();
      break;
    case "Stop":
      out.stop_hook_active = data.stop?.active ?? false;
      out.last_assistant_message = data.settle?.lastAssistantText ?? "";
      out.background_tasks = [];
      out.session_crons = [];
      break;
    case "StopFailure": {
      const message = data.settle?.error?.message ?? data.settle?.lastAssistantText ?? "";
      out.error = stopFailureType(data);
      out.error_details = message;
      out.last_assistant_message = message;
      break;
    }
    case "Interrupt": {
      const facts = interruptFacts(data);
      out.source = facts?.source;
      out.reason = facts?.reason;
      out.via =
        data.session.mode === INTERRUPT.clientMode ? INTERRUPT.viaClient : INTERRUPT.viaTerminal;
      break;
    }
    case "PreCompact":
      out.trigger = compactTrigger(data);
      out.custom_instructions = data.compaction?.customInstructions || null;
      break;
    case "PostCompact":
      out.trigger = compactTrigger(data);
      out.compact_summary = data.compaction?.summary ?? "";
      break;
    case "SessionEnd":
      out.reason = endReason(data);
      break;
  }
  return out;
}

function envFile(sessionId: string): string | undefined {
  const dir = privateSessionDir("rosetta-claude-env", sessionId);
  if (dir === undefined) return undefined;
  const path = join(dir, "env.sh");
  try {
    writeFileSync(path, "", { flag: "a", mode: 0o600 });
    return path;
  } catch {
    return undefined;
  }
}

function env(handler: HookHandler, data: EventData) {
  const set: Record<string, string> = { [ENV.projectDir]: data.session.launchCwd };
  const file = handler.nativeEvent === "SessionStart" ? envFile(data.session.id) : undefined;
  if (file !== undefined) set[ENV.envFile] = file;
  const effort = EVENTS[handler.nativeEvent as ClaudeEvent].effort ? effortLevel(data) : undefined;
  if (effort !== undefined) set[ENV.effort] = effort;
  const unset = [
    ...(effort === undefined ? [ENV.effort] : []),
    ...ENV.removed,
    ...Object.keys(process.env).filter((name) => ENV.removedPattern.test(name)),
  ];
  return { set, unset };
}

function spawn(
  handler: HookHandler,
  data: EventData,
  environment: Readonly<Record<string, string | undefined>>,
): SpawnPlan {
  const own = handlerData.get(handler);
  const command = commandOf(handler);
  if (own?.args) {
    const dir = data.session.launchCwd;
    return {
      kind: "exec",
      file: placeholders(command, dir),
      args: own.args.map((arg) => placeholders(arg, dir)),
    };
  }
  const win32 = process.platform === "win32";
  const powershell = {
    kind: "shell" as const,
    shell: win32 ? ENV.powershell.win32 : ENV.powershell.other,
    shellArgs: ENV.powershellArgs,
    command,
  };
  if (own?.shell === "powershell") return powershell;
  if (!win32) return { kind: "shell", shell: SPAWN.posixShell, shellArgs: SPAWN.bashArgs, command };
  const gitBash = environment[ENV.gitBashPath] || ENV.gitBashDefault;
  return existsSync(gitBash)
    ? { kind: "shell", shell: gitBash, shellArgs: SPAWN.bashArgs, command }
    : powershell;
}

function commandOf(handler: HookHandler): string {
  return handlerData.get(handler)?.command ?? handler.command;
}

const RULES: Omit<ReplyRules, "fields"> = {
  stdout: { opens: ["{"], mustClose: true, plain: "text" },
  exit: {
    blockingExit: REPLY.blockingExit,
    stderr: "all",
    requireStderr: false,
    jsonOnBlockingExit: "read",
    jsonOnOtherExit: "read",
    truncated: "failure",
  },
};

function cap(text: string, sessionId: string): string {
  if (text.length <= OUTPUT.textCap) return text;
  const dir = privateSessionDir(OUTPUT.savedDir, sessionId);
  if (dir !== undefined) {
    const path = join(dir, `${randomUUID()}.txt`);
    try {
      writeFileSync(path, text, { flag: "wx", mode: 0o600 });
      return `${OUTPUT.savedNote(text.length, path)}\n${text.slice(0, OUTPUT.previewChars)}`;
    } catch {}
  }
  return capText(text, OUTPUT.textCap, OUTPUT.truncationMarker);
}

function includes(list: readonly string[], event: string): boolean {
  return list.includes(event);
}

const syncStartTexts = new Map<string, number>();
const lastAsyncStart = new Map<string, { text: string; sync: number }>();

function repeatsLastStart(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  texts: readonly string[],
): boolean {
  const key = `${data.session.id}\0${handler.identity}`;
  const text = texts.join("\n\n");
  const sync = syncStartTexts.get(data.session.id) ?? 0;
  const last = lastAsyncStart.get(key);
  const fresh = (ASYNC_START.redeliverAfter as readonly string[]).includes(
    startSource(binding, data),
  );
  lastAsyncStart.set(key, { text, sync });
  return !fresh && last !== undefined && last.text === text && last.sync === sync;
}

function parse(
  handler: HookHandler,
  binding: EventBinding,
  data: EventData,
  view: ToolView | undefined,
  result: ExecResult,
): HookOutcome {
  const event = handler.nativeEvent as ClaudeEvent;
  const empty: HookOutcome = { context: [], messages: [] };
  const capped = (text: string) => cap(text, data.session.id);
  const withoutGitBash = handlerData.get(handler)?.withoutGitBash === true;
  const failed = (failure: string): HookOutcome => ({
    ...empty,
    failure: withoutGitBash ? `${failure}; ${HANDLER.withoutGitBash.reason}` : failure,
  });
  const reply: HookReply = readReply({ ...RULES, fields: FIELDS[event] }, result, event);
  if (includes(REPLY.ignored, event))
    return reply.exit === "none" && reply.failure ? { ...empty, failure: reply.failure } : empty;
  if (reply.failure !== undefined) return failed(reply.failure);
  if (reply.exit === "other" && handler.failClosed)
    return failed(
      `exit ${result.exitCode}${result.stderr.trim() ? `: ${result.stderr.trim().split("\n")[0]}` : ""}`,
    );
  if (reply.exit === "blocking" && includes(REPLY.stderrToUser, event))
    return { ...empty, messages: reply.reason ? [capped(reply.reason)] : [] };
  const command = shownCommand(handler);
  const hook = view && EVENTS[event].matcher === "tool" ? `${event}:${view.name}` : event;
  const messages = includes(REPLY.discardControl, event) ? [] : reply.messages.map(capped);
  const added = reply.context.map(capped);
  const plain =
    reply.text !== undefined && includes(REPLY.plainContext, event) ? [capped(reply.text)] : [];
  const context =
    event === "Stop"
      ? added
      : [
          ...added.map((text) => WORDING.context(hook, text)),
          ...plain.map((text) =>
            includes(WORDING.plainStdoutEvents, event)
              ? WORDING.plainStdout(
                  includes(WORDING.plainStdoutSourced, event)
                    ? `${event}:${startSource(binding, data)}`
                    : hook,
                  text,
                )
              : text,
          ),
        ];
  if (handler.execution === "async") {
    const texts = [...context, ...messages];
    if (event === "SessionStart" && repeatsLastStart(handler, binding, data, texts)) return empty;
    return { context: texts, messages: [] };
  }
  if (event === "SessionStart" && context.length)
    syncStartTexts.set(data.session.id, (syncStartTexts.get(data.session.id) ?? 0) + 1);
  const outcome: HookOutcome & { context: string[]; messages: string[] } = { context, messages };
  const stderrReason =
    reply.exit === "blocking" &&
    reply.reason !== undefined &&
    reply.reason === result.stderr.trim();
  const reason = stderrReason
    ? WORDING.stderrReason(command, reply.reason as string)
    : (reply.reason ?? `${event} hook gave no reason`);
  if (reply.halt !== undefined && !includes(REPLY.discardControl, event)) {
    outcome.halt = {
      reason: reply.halt || `${event} hook stopped the agent`,
      timing: event === "PreToolUse" ? "after-tool" : "now",
    };
    if (event === "Stop") return { ...outcome, context: [] };
  }
  switch (event) {
    case "PreToolUse":
      if (reply.values.permissionDecision === "defer") {
        outcome.halt = { reason: WORDING.deferred, timing: "now" };
        break;
      }
      if (reply.effect === "block")
        outcome.block = WORDING.toolError(event, view?.name ?? "", reason);
      else if (reply.effect === "ask") outcome.ask = reply.reason ?? "";
      if (
        (reply.effect === "allow" || reply.effect === "ask") &&
        reply.values.updatedInput !== undefined
      )
        outcome.updatedInput = reply.values.updatedInput;
      break;
    case "PostToolUse": {
      if (reply.effect === "block")
        outcome.block = WORDING.toolBlocking(event, view?.name ?? "", command, reason);
      const replacement =
        data.tool?.call.mcp !== undefined
          ? (reply.values.updatedMCPToolOutput ?? reply.values.updatedToolOutput)
          : asRecord(reply.values.updatedToolOutput);
      if (replacement !== undefined && view)
        outcome.replaceOutput = replacementText(view, replacement);
      break;
    }
    case "PostToolUseFailure":
      if (reply.effect === "block")
        outcome.block = WORDING.toolBlocking(event, view?.name ?? "", command, reason);
      break;
    case "Stop":
      if (reply.effect === "block") outcome.block = reason;
      if (context.length) outcome.continueWith = context.join("\n\n");
      outcome.context = [];
      break;
    case "PreCompact":
    case "UserPromptSubmit":
      if (reply.effect === "block") outcome.block = reason;
      break;
    default:
      break;
  }
  return outcome;
}

function shownCommand(handler: HookHandler): string {
  const own = handlerData.get(handler);
  return [commandOf(handler), ...(own?.args ?? [])].join(" ");
}

function continuation(environment: Readonly<Record<string, string | undefined>>) {
  const value = envNumber(environment, CONTINUATION.env);
  const max =
    value === undefined || value < 0 || !Number.isInteger(value)
      ? CONTINUATION.defaultCap
      : value === CONTINUATION.disabledValue
        ? undefined
        : value;
  return { max, reset: CONTINUATION.reset, consultAtCap: true };
}

const bindings: EventBinding[] = [
  ...Object.entries(EVENTS).map(([name, facts]): EventBinding => {
    const event = name as ClaudeEvent;
    const binding: EventBinding = { nativeEvent: event, moment: facts.moment, role: facts.role };
    switch (event) {
      case "PostToolUse":
        return { ...binding, when: (data) => data.tool?.result?.isError === false };
      case "PostToolUseFailure":
        return {
          ...binding,
          when: (data) =>
            data.tool?.result?.isError === true && data.tool.result.abortedBy !== "user",
        };
      case "Stop":
        return {
          ...binding,
          when: (data) => data.settle?.outcome === "completed" && !cutOff(data),
        };
      case "StopFailure":
        return {
          ...binding,
          when: (data) =>
            cutOff(data) ||
            (data.settle?.outcome === "error" && data.settle.error?.source !== "agent"),
        };
      case "Interrupt":
        return { ...binding, when: (data) => interruptFacts(data) !== undefined };
      default:
        return binding;
    }
  }),
  { nativeEvent: "SessionStart", moment: COMPACT_SESSION_START.moment, role: "session-context" },
];

export const claudeHooks: HookProtocol = {
  rediscover: "prompt",
  discover,
  configStamp,
  bindings,
  toolViews: claudeToolViews,
  selects,
  dedupeKey: (handler) => {
    const own = handlerData.get(handler);
    return JSON.stringify([commandOf(handler), own?.args ?? null, own?.shell ?? "bash"]);
  },
  policy,
  payload,
  stdin: (value) => JSON.stringify(value),
  cwd: (_handler, data) => data.session.cwd,
  env,
  spawn,
  outputLimitBytes: OUTPUT.outputLimitBytes,
  asyncConcurrency: undefined,
  parse,
  continuation,
  stopFeedback: WORDING.stopFeedback,
  wordsToolNotes: true,
  sessionSource,
  endReason: (reason) => END_REASONS.map[reason],
};
