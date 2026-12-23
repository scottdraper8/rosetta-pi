import { createHash } from "node:crypto";
import { join } from "node:path";
import type { TestEnv } from "./env.ts";
import { json } from "./env.ts";

/**
 * Codex hook trust, ported for the tests from openai/codex@cc8ab2ea (codex-rs/hooks/src/lib.rs
 * hook_key and hook_event_key_label; hooks/src/engine/discovery.rs hook_hash and
 * normalize_command_hook, normalize_additional_context_limit (lines 1039-1071) and the handler
 * config it rebuilds at lines 747-777 for command hooks and 794-858 for mcp_tool hooks;
 * protocol/src/hooks.rs HookHandlerConfig serialization; config/src/fingerprint.rs version_for_toml).
 * additionalContextLimit is ported only for the events that keep it (PreToolUse, PostToolUse,
 * SessionStart, UserPromptSubmit, SubagentStart). The port is checked against
 * the upstream fingerprint vector in tests/oracle/codex-trust-hash.test.ts.
 */

export const CODEX_EVENT_LABELS: Record<string, string> = {
  PreToolUse: "pre_tool_use",
  PermissionRequest: "permission_request",
  PostToolUse: "post_tool_use",
  PreCompact: "pre_compact",
  PostCompact: "post_compact",
  SessionStart: "session_start",
  SessionEnd: "session_end",
  UserPromptSubmit: "user_prompt_submit",
  SubagentStart: "subagent_start",
  SubagentStop: "subagent_stop",
  Stop: "stop",
  Interrupt: "interrupt",
  PreModelRequest: "pre_model_request",
  PostModelRequest: "post_model_request",
};

const MATCHER_EVENTS = new Set([
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SessionStart",
  "SessionEnd",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
]);

const CONTEXT_LIMIT_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "SessionStart",
  "UserPromptSubmit",
  "SubagentStart",
]);

export interface CodexCommandHook {
  command: string;
  timeout?: number;
  async?: boolean;
  statusMessage?: string;
  onFailure?: "continue" | "block";
  includeWorkspaceRoots?: boolean;
  additionalContextLimit?: number;
}

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
};

/** version_for_toml over a TOML value already converted to JSON (TOML has no null). */
export function versionForToml(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(sortKeys(value)))
    .digest("hex")}`;
}

function normalizedTimeout(event: string, timeout: number | undefined): number {
  if (event === "SessionEnd" || event === "Interrupt")
    return Math.min(Math.max(timeout ?? 1, 1), 3);
  return Math.max(timeout ?? 600, 1);
}

/** The trusted_hash Codex computes for one handler of a matcher group. */
export function codexHookHash(event: string, matcher: string | undefined, hook: CodexHook): string {
  const handler: Record<string, unknown> =
    "server" in hook
      ? {
          type: "mcp_tool",
          server: hook.server,
          tool: hook.tool,
          input: hook.input ?? {},
          timeout: normalizedTimeout(event, hook.timeout),
        }
      : {
          type: "command",
          command: hook.command,
          timeout: normalizedTimeout(event, hook.timeout),
          async: hook.async ?? false,
        };
  if (hook.statusMessage !== undefined) handler.statusMessage = hook.statusMessage;
  if (hook.onFailure !== undefined) handler.onFailure = hook.onFailure;
  if (hook.includeWorkspaceRoots) handler.includeWorkspaceRoots = true;
  let limit = CONTEXT_LIMIT_EVENTS.has(event) ? hook.additionalContextLimit : undefined;
  if (limit !== undefined && "server" in hook && !(limit >= 1 && limit <= 10_000)) limit = 10_000;
  if (limit !== undefined && limit !== 2500) handler.additionalContextLimit = limit;
  const identity: Record<string, unknown> = {
    event_name: CODEX_EVENT_LABELS[event],
    hooks: [handler],
  };
  const effectiveMatcher = MATCHER_EVENTS.has(event) ? matcher : undefined;
  if (effectiveMatcher !== undefined) identity.matcher = effectiveMatcher;
  return versionForToml(identity);
}

export const codexHookKey = (source: string, event: string, group: number, handler: number) =>
  `${source}:${CODEX_EVENT_LABELS[event]}:${group}:${handler}`;

export interface CodexMcpToolHook {
  server: string;
  tool: string;
  input?: Record<string, unknown>;
  timeout?: number;
  statusMessage?: string;
  onFailure?: "continue" | "block";
  includeWorkspaceRoots?: boolean;
  additionalContextLimit?: number;
}

export type CodexHook = CodexCommandHook | CodexMcpToolHook;

export interface CodexGroup {
  matcher?: string;
  hooks: CodexHook[];
}

export interface CodexHookState {
  trusted?: boolean;
  enabled?: boolean;
  /** Overrides the computed trusted_hash. */
  hash?: string;
}

const tomlString = (value: string) => JSON.stringify(value);

/**
 * Writes a Codex hooks.json at `source` and returns the `[hooks.state]` TOML that trusts every
 * handler (unless `state` says otherwise), the way Codex's review flow persists it.
 */
export function writeCodexHooksFile(
  env: TestEnv,
  source: string,
  events: Record<string, CodexGroup[]>,
  state: (event: string, group: number, handler: number) => CodexHookState = () => ({}),
): string {
  const hooks: Record<string, unknown[]> = {};
  const toml: string[] = [];
  for (const [event, groups] of Object.entries(events)) {
    hooks[event] = groups.map((group, groupIndex) => {
      group.hooks.forEach((hook, handlerIndex) => {
        const s = state(event, groupIndex, handlerIndex);
        const lines: string[] = [];
        if (s.trusted !== false) {
          lines.push(
            `trusted_hash = ${tomlString(s.hash ?? codexHookHash(event, group.matcher, hook))}`,
          );
        }
        if (s.enabled !== undefined) lines.push(`enabled = ${s.enabled}`);
        if (lines.length) {
          toml.push(
            `[hooks.state.${tomlString(codexHookKey(source, event, groupIndex, handlerIndex))}]`,
            ...lines,
            "",
          );
        }
      });
      return {
        ...(group.matcher !== undefined ? { matcher: group.matcher } : {}),
        hooks: group.hooks.map((hook) => ({
          type: "server" in hook ? "mcp_tool" : "command",
          ...hook,
        })),
      };
    });
  }
  env.write(source, json({ hooks }));
  return toml.join("\n");
}

/** Writes `$CODEX_HOME/hooks.json` and a `config.toml` holding `extraConfig` and the trust state. */
export function writeCodexUserHooks(
  env: TestEnv,
  events: Record<string, CodexGroup[]>,
  state: (event: string, group: number, handler: number) => CodexHookState = () => ({}),
  extraConfig = "",
): string {
  const source = join(env.codexHome, "hooks.json");
  const toml = writeCodexHooksFile(env, source, events, state);
  env.write(join(env.codexHome, "config.toml"), `${extraConfig}\n${toml}`);
  return source;
}
