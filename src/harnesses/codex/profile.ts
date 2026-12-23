import type { MatcherGrammar } from "../common/matcher.js";
import type { BindingRole, ImportedGoalStatus, Moment } from "../types.js";

/** The upstream this module follows; the ledger artifacts carry the same identity. */
export const target = {
  product: "Codex CLI",
  version: "rust-v0.180.0, cc8ab2ea5654c15673ca3095fee461c88429a0c3",
  docsRetrieved: "2026-12-21",
} as const;

export const HOME = {
  claims: ["CX-1"],
  variable: "CODEX_HOME",
  defaultDir: ".codex",
  configFile: "config.toml",
  hooksFile: "hooks.json",
} as const;

export const LAYERS = {
  claims: ["CX-7", "CX-27", "CX-28", "X-1@codex", "X-2@codex", "X-11@codex"],
  systemDir: "/etc/codex",
  /** Under %ProgramData% on Windows. */
  windowsSystemDir: ["OpenAI", "Codex"],
  windowsProgramData: "C:\\ProgramData",
  projectDir: ".codex",
  requirementsFile: "requirements.toml",
  rootMarkersKey: "project_root_markers",
  defaultRootMarkers: [".git"],
  /** A `.git` directory counts as a marker only when it holds this entry. */
  gitMarker: ".git",
  gitHead: "HEAD",
  projectsKey: "projects",
  trustKey: "trust_level",
  trusted: "trusted",
  untrusted: "untrusted",
} as const;

export const FEATURES = {
  claims: ["CX-8"],
  table: "features",
  /** Applied in key order, so `hooks` wins over the legacy alias in the same table. */
  keys: ["codex_hooks", "hooks"],
  defaultEnabled: true,
} as const;

export const REQUIREMENTS = {
  claims: ["CX-29"],
  managedOnlyKey: "allow_managed_hooks_only",
  hooksKey: "hooks",
  managedDirKey: "managed_dir",
  windowsManagedDirKey: "windows_managed_dir",
} as const;

export const RULES = {
  claims: ["CX-2", "CX-3"],
  /** Tried in order; the first whose trimmed text is non-empty is used. */
  globalFiles: ["AGENTS.override.md", "AGENTS.md"],
} as const;

export const PROMPTS = {
  claims: ["CX-5", "X-9@codex"],
  /** Documented under CODEX_HOME, but rust-v0.180.0 has no loader for it. */
  dir: "prompts",
} as const;

export const SKILLS = {
  claims: ["CX-4", "CX-34", "X-8@codex"],
  dir: "skills",
  /** Files at walk depth 6 (root children are depth 1), so a skill folder sits at most 5 deep. */
  maxDepth: 5,
} as const;

export const MCP = {
  claims: ["CX-6"],
  serversKey: "mcp_servers",
  enabledKey: "enabled",
} as const;

export const GOALS = {
  claims: ["CX-22", "CX-23", "CX-24", "CX-25", "CX-31"],
  homeKey: "sqlite_home",
  homeEnv: "CODEX_SQLITE_HOME",
  goalsFile: "goals_1.sqlite",
  stateFile: "state_5.sqlite",
  /** budget_limited and complete are terminal; blocked and usage_limited wait to resume. */
  statuses: {
    active: "active",
    paused: "paused",
    blocked: "paused",
    usage_limited: "paused",
    budget_limited: "cancelled",
    complete: "complete",
  } as Readonly<Record<string, ImportedGoalStatus>>,
} as const;

export type CodexEvent =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "Stop"
  | "PreCompact"
  | "PostCompact"
  | "SessionEnd"
  | "Interrupt"
  | "PreModelRequest"
  | "PostModelRequest";

export type UnboundEvent = "PermissionRequest" | "SubagentStart" | "SubagentStop";

export interface EventFacts {
  label: string;
  moment: Moment;
  role: BindingRole;
  /** What the matcher is tested against; `none` when Codex ignores the matcher. */
  matcher: "tool" | "source" | "reason" | "trigger" | "none";
  /** Exit 2 with non-empty stderr blocks, stops or continues. */
  exit2: boolean;
  /** Plain (non-JSON) stdout on exit 0: model context, ignored, or a failure. */
  plain: "context" | "ignore" | "failure";
  /** onFailure: "block" is accepted for this event. */
  failClosed: boolean;
  /** The event carries additionalContext, so additionalContextLimit stays in the trust hash. */
  contextLimit: boolean;
}

export const EVENTS: Readonly<Record<CodexEvent, EventFacts>> = {
  SessionStart: {
    label: "session_start",
    moment: "session_start",
    role: "session-context",
    matcher: "source",
    exit2: false,
    plain: "context",
    failClosed: true,
    contextLimit: true,
  },
  UserPromptSubmit: {
    label: "user_prompt_submit",
    moment: "prompt",
    role: "prompt-gate",
    matcher: "none",
    exit2: true,
    plain: "context",
    failClosed: true,
    contextLimit: true,
  },
  PreToolUse: {
    label: "pre_tool_use",
    moment: "tool_call",
    role: "tool-gate",
    matcher: "tool",
    exit2: true,
    plain: "ignore",
    failClosed: true,
    contextLimit: true,
  },
  PostToolUse: {
    label: "post_tool_use",
    moment: "tool_result",
    role: "tool-result",
    matcher: "tool",
    exit2: true,
    plain: "ignore",
    failClosed: true,
    contextLimit: true,
  },
  Stop: {
    label: "stop",
    moment: "settle",
    role: "stop-gate",
    matcher: "none",
    exit2: true,
    plain: "failure",
    failClosed: true,
    contextLimit: false,
  },
  PreCompact: {
    label: "pre_compact",
    moment: "compact_before",
    role: "compact-gate",
    matcher: "trigger",
    exit2: false,
    plain: "ignore",
    failClosed: true,
    contextLimit: false,
  },
  PostCompact: {
    label: "post_compact",
    moment: "compact_after",
    role: "observe",
    matcher: "trigger",
    exit2: false,
    plain: "ignore",
    failClosed: true,
    contextLimit: false,
  },
  SessionEnd: {
    label: "session_end",
    moment: "session_end",
    role: "observe",
    matcher: "reason",
    exit2: false,
    plain: "ignore",
    failClosed: false,
    contextLimit: false,
  },
  Interrupt: {
    label: "interrupt",
    moment: "interrupt",
    role: "observe",
    matcher: "none",
    exit2: false,
    plain: "failure",
    failClosed: false,
    contextLimit: false,
  },
  PreModelRequest: {
    label: "pre_model_request",
    moment: "turn_start",
    role: "observe",
    matcher: "none",
    exit2: false,
    plain: "ignore",
    failClosed: false,
    contextLimit: false,
  },
  PostModelRequest: {
    label: "post_model_request",
    moment: "turn_end",
    role: "observe",
    matcher: "none",
    exit2: false,
    plain: "ignore",
    failClosed: false,
    contextLimit: false,
  },
};

export const UNBOUND_EVENTS: Readonly<Record<UnboundEvent, { label: string; matcher: boolean }>> = {
  PermissionRequest: { label: "permission_request", matcher: true },
  SubagentStart: { label: "subagent_start", matcher: true },
  SubagentStop: { label: "subagent_stop", matcher: true },
};

export const HANDLER = {
  claims: ["CX-9", "X-12@codex", "X-13@codex", "X-20@codex", "X-21@codex", "X-24@codex"],
  fileKeys: ["description", "hooks"],
  runnableType: "command",
  mcpToolType: "mcp_tool",
  /** Types Codex parses and then skips as "not supported yet". */
  skippedTypes: ["prompt", "agent"],
  failurePolicies: ["continue", "block"],
  blockPolicy: "block",
  defaultContextLimit: 2500,
  /** An mcp_tool limit outside 1..10000 becomes 10000. */
  mcpContextLimitMax: 10000,
  /** Async SessionEnd hooks run synchronously. */
  syncOnlyEvents: ["SessionEnd"],
  /** Handler keys other harnesses define that Codex ignores. */
  ignoredKeys: ["args", "if", "shell"],
} as const;

export const TIMEOUTS = {
  claims: ["CX-20", "X-22@codex"],
  defaultSeconds: 600,
  minSeconds: 1,
  /** Default 1 s, clamped to 1..3 s. */
  shortEvents: ["SessionEnd", "Interrupt"],
  shortDefaultSeconds: 1,
  shortMaxSeconds: 3,
} as const;

export const MATCHER: MatcherGrammar = {
  matchAll: ["", "*"],
  exact: { alphabet: /^[A-Za-z0-9_|]+$/, separators: /\|/, trimNames: false },
  anchor: "none",
  flags: "u",
};

export const TOOLS = {
  claims: ["CX-13", "CX-14", "CX-15", "X-31@codex"],
  bash: "Bash",
  applyPatch: "apply_patch",
  /** Matcher aliases of apply_patch, after its own name. */
  applyPatchAliases: ["Write", "Edit"],
  mcpPrefix: "mcp__",
  mcpSeparator: "__",
} as const;

export const PAYLOAD = {
  claims: ["CX-17", "CX-18", "CX-32", "X-25@codex", "X-26@codex", "X-27@codex", "X-28@codex"],
  /** Pi asks no approval before a tool runs, which Codex reports as approval policy never. */
  permissionMode: "bypassPermissions",
  sessionEndReason: "other",
  requestKind: "sampling",
  attemptNumber: 1,
  sources: { startup: "startup", reload: "resume", new: "clear", resume: "resume", fork: "fork" },
  compactSource: "compact",
  triggers: { manual: "manual", threshold: "auto", overflow: "auto" },
  modelStatus: { completed: "completed", aborted: "cancelled", error: "failed" },
} as const;

export const SPAWN = {
  claims: ["X-14@codex", "X-15@codex", "X-16@codex", "CX-21"],
  shellEnv: "SHELL",
  shellFallback: "/bin/sh",
  shellArgs: ["-lc"],
  windowsShellEnv: "COMSPEC",
  windowsShellFallback: "cmd.exe",
  windowsShellArgs: ["/C"],
  /** Never passed to hooks; matched case-insensitively. */
  nonInheritable: [
    "CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN",
    "NODE_REPL_AUTH_TOKEN",
    "CODEX_GUARDIAN_DECISIONS_API_KEY",
    "OPENAI_FEDERATION_RULE_ID",
    "OPENAI_IDENTITY_TOKEN_FILE",
    "OPENAI_IDENTITY_TOKEN_SOURCE",
    "OPENAI_SPIFFE_AUDIENCE",
    "OPENAI_SPIFFE_ID",
    "OPENAI_WORKLOAD_IDENTITY_CONTEXT",
  ],
  asyncConcurrency: 8,
  /** Local hook runs have no output cap; this only bounds memory. */
  outputLimitBytes: 64 * 1024 * 1024,
} as const;

export const OUTPUT = {
  claims: ["CX-19", "CX-30", "CX-33", "X-19@codex", "X-29@codex", "X-33@codex"],
  /** hookSpecificOutput.hookEventName accepts any of these, whatever event ran. */
  eventNames: [
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "PreCompact",
    "PostCompact",
    "SessionStart",
    "UserPromptSubmit",
    "SubagentStart",
    "SubagentStop",
    "Stop",
    "Interrupt",
  ],
  postToolStopped: "PostToolUse hook stopped execution",
} as const;

export const DECLINED = {
  plugins:
    "Codex plugin hooks and plugin skills are not imported (D6); only config-layer and requirements.toml hooks run",
  managedSources:
    "MDM, cloud-managed and legacy managed_config.toml layers are not read; only /etc/codex/requirements.toml managed hooks are",
  prompts:
    "Codex rust-v0.180.0 has no custom prompt loader, so $CODEX_HOME/prompts is not imported",
} as const;
