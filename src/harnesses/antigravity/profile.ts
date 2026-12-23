import type { MatcherGrammar } from "../common/matcher.js";
import type { BindingRole, Moment } from "../types.js";

/** The upstream this module follows; the ledger artifacts carry the same identity. */
export const target = {
  product: "Antigravity CLI (agy)",
  version: "1.6.1",
  docsRetrieved: "2026-12-20",
} as const;

export const HOME = {
  claims: ["AG-1"],
  defaultDir: ".gemini",
  configDir: "config",
} as const;

export const REPO = {
  claims: ["X-1@antigravity", "X-2@antigravity"],
  /** Any `.git` entry, or a Jujutsu `.jj` directory (non-colocated workspaces have no `.git`). */
  markers: [
    { name: ".git", dirMustContain: undefined },
    { name: ".jj", dirMustContain: undefined },
  ],
} as const;

export const CUSTOMIZATION = {
  claims: ["AG-4", "AG-5", "AG-9", "AG-12", "AG-42"],
  /** Customization folder names at each project level, in the order they are read. */
  dirs: [".agents", ".agent", "_agents", "_agent"],
  /** The folder whose AGENTS.md and GEMINI.md are context files (the aliases are not attested for them). */
  contextDir: ".agents",
} as const;

export const CONTEXT = {
  claims: ["AG-2", "AG-4", "AG-8"],
  /** Under the home, in load order. */
  userFiles: ["GEMINI.md", "AGENTS.md", "config/GEMINI.md", "config/AGENTS.md"],
  projectFiles: ["AGENTS.md", "GEMINI.md"],
  descriptionKeys: ["description", "summary"],
} as const;

export const RULES = {
  claims: ["AG-3", "AG-5", "AG-6", "AG-7", "AG-8", "X-3@antigravity", "X-4@antigravity"],
  userDir: "config/rules",
  projectDir: "rules",
  extension: ".md",
  /** Exact values after trimming; any other spelling discards the rule. */
  triggers: {
    always_on: "always",
    model_decision: "model_decision",
    glob: "glob",
    manual: "manual",
  },
  /** RuleFrontmatter: every field is a Go string. */
  keys: { trigger: "trigger", description: "description", globs: "globs", glob: "glob" },
  globSeparator: ",",
} as const;

export const SKILLS = {
  claims: ["AG-9", "X-8@antigravity"],
  /** User roots under the home in precedence order, around the project roots. */
  userBeforeProject: ["antigravity-cli/skills", "skills"],
  userAfterProject: ["config/skills", "antigravity/skills"],
  /** Relative to the home directory, lowest precedence. */
  crossTool: ".agents/skills",
  projectDir: "skills",
} as const;

export const MCP = {
  claims: ["AG-11"],
  userFile: "config/mcp_config.json",
  projectFile: ".agents/mcp_config.json",
  serversKey: "mcpServers",
} as const;

export const HOOKS = {
  claims: ["AG-12", "AG-13", "AG-42", "X-13@antigravity"],
  userFile: "config/hooks.json",
  file: "hooks.json",
  enabledKey: "enabled",
  groupKeys: { matcher: "matcher", hooks: "hooks" },
  handlerKeys: {
    type: "type",
    command: "command",
    timeout: "timeout",
    prompt: "prompt",
    model: "model",
  },
  defaultType: "command",
  promptType: "prompt",
  promptModels: ["inherit", "flash", "pro", "flash_lite"],
  /** Events that reject prompt handlers. */
  promptRejected: ["PostToolUse"],
  /** Keys other harnesses define that Antigravity handlers do not have. */
  foreignKeys: ["args", "async", "if", "commandWindows"],
  int32: { min: -2147483648, max: 2147483647 },
} as const;

export interface EventFacts {
  moment: Moment;
  role: BindingRole;
  /** Tool events take matcher groups; the others take flat handler lists and ignore matchers. */
  tool: boolean;
  claims: readonly string[];
}

/** Antigravity hooks.json events and the Pi moment each fires at. */
export const EVENTS = {
  SessionStart: {
    moment: "session_start",
    role: "session-context",
    tool: false,
    claims: ["AG-14", "AG-33", "X-25@antigravity"],
  },
  PreToolUse: {
    moment: "tool_call",
    role: "tool-gate",
    tool: true,
    claims: ["AG-14", "AG-28", "AG-30"],
  },
  PostToolUse: {
    moment: "tool_result",
    role: "tool-result",
    tool: true,
    claims: ["AG-14", "AG-15", "AG-31"],
  },
  PreInvocation: {
    moment: "turn_start",
    role: "turn-gate",
    tool: false,
    claims: ["AG-14", "AG-51", "X-25@antigravity"],
  },
  PostInvocation: {
    moment: "turn_end",
    role: "turn-gate",
    tool: false,
    claims: ["AG-14", "AG-51", "X-25@antigravity"],
  },
  Stop: {
    moment: "settle",
    role: "stop-gate",
    tool: false,
    claims: ["AG-14", "AG-32", "X-25@antigravity"],
  },
} as const satisfies Record<string, EventFacts>;

export type AntigravityEvent = keyof typeof EVENTS;

/** Stop also fires when the loop ends for other reasons; these are observed, never continued. */
export const STOP_REASONS = {
  claims: ["AG-25", "X-25@antigravity"],
  completed: "NO_TOOL_CALL",
  error: "ERROR",
  interrupt: { user: "USER_CANCELED", "hook-halt": "TERMINAL_CUSTOM_HOOK" },
} as const;

/** CompileToolMatcher: "" and exactly "*" match all; otherwise RE2 anchored as \A(?:m)\z. */
export const MATCHER: MatcherGrammar & {
  claims: readonly string[];
  re2Rejects: { groupHeads: readonly string[]; escapes: string };
} = {
  claims: ["AG-16", "X-30@antigravity"],
  matchAll: ["", "*"],
  exact: undefined,
  anchor: "full",
  flags: "",
  /** RE2 syntax errors JavaScript accepts: lookaround groups, backreferences, `\Z` and `\C`. */
  re2Rejects: { groupHeads: ["?=", "?!", "?<=", "?<!"], escapes: "123456789kZC" },
};

export const TOOLS = {
  claims: ["AG-17", "AG-18", "AG-19", "AG-20", "AG-21", "X-31@antigravity", "X-32@antigravity"],
  shell: { name: "run_command", command: "CommandLine", waitMs: "WaitMsBeforeAsync" },
  /** Keys a hook may overwrite that change nothing Pi runs. */
  shellIgnored: ["WaitMsBeforeAsync", "toolSummary"],
  read: { name: "read_file", path: "Path", start: "StartLine", end: "EndLine" },
  write: { name: "write_file", path: "Path", content: "Content", overwrite: "Overwrite" },
  edit: { name: "edit_file", path: "Path", target: "Target", replacement: "Replacement" },
  mcpPrefix: "mcp_",
  mcpSeparator: "_",
} as const;

/** JSON names of the payload fields (hooks.proto), every one emitted with its zero value. */
export const PAYLOAD = {
  claims: ["AG-22", "AG-23", "AG-24", "AG-25", "AG-26", "AG-40", "AG-41", "AG-49", "AG-50"],
  common: {
    conversationId: "conversationId",
    rootConversationId: "rootConversationId",
    workspacePaths: "workspacePaths",
    transcriptPath: "transcriptPath",
    artifactDirectoryPath: "artifactDirectoryPath",
    modelName: "modelName",
    lastUserInput: "lastUserInput",
    hookEventName: "hookEventName",
    cwd: "cwd",
  },
  tool: { toolCall: "toolCall", stepIdx: "stepIdx", error: "error", result: "result" },
  toolCall: { id: "id", name: "name", args: "args" },
  invocation: { invocationNum: "invocationNum", initialNumSteps: "initialNumSteps" },
  stop: {
    executionNum: "executionNum",
    terminationReason: "terminationReason",
    error: "error",
    fullyIdle: "fullyIdle",
    continuationActive: "continuationActive",
  },
  /** Name prefix of the per-session temporary folder standing in for <app_data_dir>/brain/<conversationId>. */
  artifactPrefix: "rosetta-antigravity",
} as const;

/** Reply fields per event (hooks.proto JSON names). */
export const REPLY = {
  claims: ["AG-27", "AG-28", "AG-29", "AG-30", "AG-31", "AG-32", "AG-33", "AG-46", "AG-51"],
  preToolUse: {
    decision: "decision",
    reason: "reason",
    overwrite: "overwrite",
    /** Decision values and their effect; any other non-empty string is a failure. */
    decisions: {
      allow: "allow",
      auto_approve: "allow",
      deny: "block",
      deny_unless_prior_grant: "block",
      ask: "ask",
      force_ask: "ask",
    },
    /** Deprecated fields still inspected in the raw JSON under both spellings. */
    legacyAllow: ["allowTool", "allow_tool"],
    legacyDeny: ["denyReason", "deny_reason"],
  },
  postToolUse: { overwriteResult: "overwriteResult" },
  stop: {
    decision: "decision",
    reason: "reason",
    decisions: { stop: "none", continue: "continue", block: "continue" },
  },
  steps: {
    injectSteps: "injectSteps",
    terminationBehavior: "terminationBehavior",
    terminate: "terminate",
    systemMessage: "systemMessage",
    userMessage: "userMessage",
    ephemeralMessage: "ephemeralMessage",
    errorMessage: "errorMessage",
  },
} as const;

export const TIMEOUTS = {
  claims: ["AG-34"],
  defaultSeconds: 30,
} as const;

export const ENV = {
  claims: ["AG-35", "AG-44", "X-14@antigravity", "X-16@antigravity"],
  conversationId: "ANTIGRAVITY_CONVERSATION_ID",
  shell: { posix: "sh", posixArgs: ["-c"], win32: "cmd.exe", win32Args: ["/c"] },
} as const;

export const OUTPUT = {
  claims: ["X-15@antigravity", "X-33@antigravity"],
  outputLimitBytes: 1024 * 1024,
} as const;

export const CONTINUATION = {
  claims: ["X-29@antigravity"],
  max: 10,
  reset: "prompt",
} as const;

export const GOALS = {
  claims: ["AG-36", "AG-37", "AG-38", "AG-39"],
  /** App, CLI and IDE app-data folders under the home. */
  appDataDirs: ["antigravity", "antigravity-cli", "antigravity-ide"],
  brainDir: "brain",
  planFile: "implementation_plan.md",
  taskFile: "task.md",
  metadataSuffix: ".metadata.json",
} as const;

/** Upstream features rosetta does not read (D6), reported where their files exist. */
export const DECLINED = {
  claims: ["AG-10", "AG-47", "AG-48", "AG-53", "X-24@antigravity"],
  workflows: {
    userDirs: ["config/global_workflows", "config/workflows"],
    projectDir: "workflows",
    message: "Antigravity workflows are not imported; convert them to skills",
  },
  plugins: {
    userDir: "config/plugins",
    message: "Antigravity plugins (their rules, skills, MCP servers and hooks) are not loaded",
  },
  manifests: {
    files: ["rules.json", "skills.json", "agents.json", "plugins.json"],
    message:
      "Antigravity discovery manifests are not read: the agy 1.6.1 binary does not give their format",
  },
  personal: {
    file: ".gemini/config.json",
    message: "the personal customization folder named in .gemini/config.json is not read",
  },
  promptHooks: "Antigravity prompt hook (type prompt): not run by rosetta",
} as const;
