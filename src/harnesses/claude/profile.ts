import type { MatcherGrammar } from "../common/matcher.js";
import type { DecisionField, FieldSet, FieldType } from "../common/output.js";
import type { BindingRole, Moment } from "../types.js";

/** The upstream this module follows; the ledger artifacts carry the same identity. */
export const target = {
  product: "Claude Code",
  version: "2.1.357",
  docsRetrieved: "2026-12-23",
} as const;

export const HOME = {
  claims: ["CC-1"],
  variable: "CLAUDE_CONFIG_DIR",
  defaultDir: ".claude",
  /** With the variable set, the user config file moves inside the home; otherwise it sits beside it in `~`. */
  configFile: ".claude.json",
} as const;

export const MEMORY = {
  claims: ["CC-2", "CC-4", "CC-8", "CC-58", "X-2@claude", "X-5@claude"],
  userFile: "CLAUDE.md",
  /** Per directory, in load order. */
  projectFiles: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"],
  agentsFiles: ["AGENTS.md", ".claude/AGENTS.md"],
  importHops: 4,
  excludesKey: "claudeMdExcludes",
  /** `pluginConfigs.<id>.options.instructionFiles`, read from user and managed settings only. */
  instructionPlugins: ["cc-plugin-agents-md@builtin", "agents-md@builtin"],
  instructionModes: [
    "claude-md-or-agents-md",
    "claude-md-and-agents-md",
    "claude-md",
    "managed-only",
  ],
  defaultMode: "claude-md-or-agents-md",
  andAgentsMode: "claude-md-and-agents-md",
} as const;

/**
 * CLAUDE.md files below the working directory, which Claude Code loads once Claude reads, writes or
 * edits another file in their directory, and the Bash commands that count as reading one file.
 */
export const NESTED_MEMORY = {
  claims: ["CC-4"],
  files: ["CLAUDE.md", "CLAUDE.local.md"],
  /** Loaded only through a read, and only where the directory has none of `MEMORY.projectFiles`. */
  agentsFile: "AGENTS.md",
  /** Pi tools whose `path` is read or changed; `read` alone also loads a subdirectory AGENTS.md. */
  pathTools: ["read", "write", "edit"],
  readTool: "read",
  shellTool: "bash",
  /** Characters of an on-demand file Claude receives: 40,000 up to a 200K window, 150,000 at 1M. */
  sizeLimit: { largeWindowTokens: 1_000_000, small: 40_000, large: 150_000 },
  bashViews: {
    /** Every operand is a file. */
    files: ["cat", "nl", "bat", "batcat", "head", "tail"],
    /** The first operand is the pattern unless `-e` or `-f` supplies it. */
    search: ["grep", "egrep", "fgrep", "rg"],
    /** `sed -n 'X,Yp' file` only. */
    sed: "sed",
    sedScript: /^\d+(,\d+)?p$/,
    /** Options that take the next word as their value. */
    valueOptions: ["-n", "-c", "-e", "-f", "-m", "-A", "-B", "-C", "-g", "-t"],
    patternOptions: ["-e", "-f"],
    /** Pipes, redirects, command lists and substitutions disqualify a command. */
    disqualified: /[|<>;&`\n]|\$\(/,
  },
} as const;

export const RULES = {
  claims: ["CC-3", "CC-5", "CC-6", "CC-7", "X-3@claude", "X-4@claude"],
  userDir: "rules",
  projectDir: ".claude/rules",
  extension: ".md",
  pathsKey: "paths",
  pathsSeparator: ",",
  braceBudget: 1000,
} as const;

export const SKILLS = {
  claims: ["CC-9", "X-8@claude", "X-1@claude"],
  userDir: "skills",
  projectDir: ".claude/skills",
  file: "SKILL.md",
  reservedNames: ["synced", "anthropic-skills"],
  repoMarker: ".git",
} as const;

export const COMMANDS = {
  claims: ["CC-10", "X-9@claude", "X-10@claude"],
  userDir: "commands",
  projectDir: ".claude/commands",
  extension: ".md",
  namespaceSeparator: ":",
  argumentsKey: "arguments",
  descriptionKey: "description",
  wholeArguments: ["$ARGUMENTS"],
  appendUnused: "ARGUMENTS: ",
  variables: {
    sessionId: "CLAUDE_SESSION_ID",
    skillDir: "CLAUDE_SKILL_DIR",
    projectDir: "CLAUDE_PROJECT_DIR",
  },
  shellInjection: ["!`", "```!"],
} as const;

export const MCP = {
  claims: ["CC-11", "CC-12"],
  projectFile: ".mcp.json",
  serversKey: "mcpServers",
  projectsKey: "projects",
  /** Per project in `.claude.json`, for user- and local-scope servers. */
  disabledKey: "disabledMcpServers",
  /** In settings, for `.mcp.json` servers. */
  projectDisabledKey: "disabledMcpjsonServers",
} as const;

export const SETTINGS = {
  claims: ["CC-13", "CC-14", "X-1@claude", "X-11@claude"],
  userFile: "settings.json",
  projectFile: ".claude/settings.json",
  localFile: ".claude/settings.local.json",
  managedDir: {
    darwin: "/Library/Application Support/ClaudeCode",
    linux: "/etc/claude-code",
    win32: "C:\\Program Files\\ClaudeCode",
  },
  managedFile: "managed-settings.json",
  managedDropIns: "managed-settings.d",
  hooksKey: "hooks",
  disableAllHooks: "disableAllHooks",
  allowManagedHooksOnly: "allowManagedHooksOnly",
  /** Highest first. */
  precedence: ["managed", "local", "project", "user"],
} as const;

export type SettingsLayer = (typeof SETTINGS.precedence)[number];

export const HANDLER = {
  claims: ["CC-15", "X-12@claude", "X-13@claude", "X-14@claude", "X-20@claude", "X-21@claude"],
  keys: {
    type: "type",
    command: "command",
    args: "args",
    if: "if",
    timeout: "timeout",
    async: "async",
    asyncRewake: "asyncRewake",
    shell: "shell",
    onFailure: "onFailure",
  },
  runnableType: "command",
  otherTypes: ["http", "mcp_tool", "prompt", "agent"],
  /** Other types that accept `onFailure`; rosetta cannot run them, so with `block` they always fail. */
  failClosedTypes: ["http", "mcp_tool"],
  shells: ["bash", "powershell"],
  failClosedValue: "block",
  /** Events where `onFailure` has no effect. */
  onFailureIgnored: ["Stop"],
  /** Events where `async` and `asyncRewake` are ignored. */
  asyncIgnored: ["Interrupt"],
  /** Events where `if` is evaluated; a handler with `if` never runs on any other event. */
  ifEvents: ["PreToolUse", "PostToolUse", "PostToolUseFailure"],
  placeholders: ["CLAUDE_PROJECT_DIR"],
} as const;

/** Which tool input an `if` rule's pattern is tested against. */
export const CONDITION = {
  claims: ["CC-20"],
  commandTools: ["Bash", "PowerShell", "Monitor"],
  pathTools: ["Read", "Edit", "Write", "NotebookEdit"],
  patternTools: ["Grep", "Glob"],
} as const;

/** Shell form: `sh -c` on macOS and Linux; Git Bash takes the same arguments on Windows. */
export const SPAWN = {
  claims: ["X-14@claude"],
  posixShell: "sh",
  bashArgs: ["-c"],
} as const;

export type MatcherValue = "tool" | "source" | "reason" | "trigger" | "error" | "none";

export interface EventFacts {
  moment: Moment;
  role: BindingRole;
  /** What the matcher is tested against; `none`: the event ignores matchers. */
  matcher: MatcherValue;
  /** The event's input carries `permission_mode`. */
  permissionMode: boolean;
  /** The event's input carries `model`. */
  model: boolean;
  /** The event's input carries `context_window`. */
  contextWindow: boolean;
  claims: readonly string[];
}

/** Claude Code events rosetta binds, with the Pi moment each fires at. */
export const EVENTS = {
  SessionStart: {
    moment: "session_start",
    role: "session-context",
    matcher: "source",
    permissionMode: false,
    model: true,
    contextWindow: false,
    claims: ["X-26@claude", "CC-28"],
  },
  UserPromptSubmit: {
    moment: "prompt",
    role: "prompt-gate",
    matcher: "none",
    permissionMode: true,
    model: false,
    contextWindow: false,
    claims: ["CC-41"],
  },
  PreToolUse: {
    moment: "tool_call",
    role: "tool-gate",
    matcher: "tool",
    permissionMode: true,
    model: true,
    contextWindow: true,
    claims: ["CC-35", "CC-37", "CC-28"],
  },
  PostToolUse: {
    moment: "tool_result",
    role: "tool-result",
    matcher: "tool",
    permissionMode: true,
    model: true,
    contextWindow: true,
    claims: ["CC-29", "CC-30", "CC-38", "CC-28"],
  },
  PostToolUseFailure: {
    moment: "tool_result",
    role: "tool-result",
    matcher: "tool",
    permissionMode: true,
    model: false,
    contextWindow: false,
    claims: ["CC-31"],
  },
  Stop: {
    moment: "settle",
    role: "stop-gate",
    matcher: "none",
    permissionMode: true,
    model: true,
    contextWindow: true,
    claims: ["CC-40", "CC-51", "CC-28"],
  },
  StopFailure: {
    moment: "settle",
    role: "observe",
    matcher: "error",
    permissionMode: false,
    model: false,
    contextWindow: false,
    claims: ["CC-54", "X-30@claude"],
  },
  Interrupt: {
    moment: "interrupt",
    role: "observe",
    matcher: "source",
    permissionMode: true,
    model: false,
    contextWindow: false,
    claims: ["CC-55", "X-25@claude"],
  },
  PreCompact: {
    moment: "compact_before",
    role: "compact-gate",
    matcher: "trigger",
    permissionMode: false,
    model: false,
    contextWindow: false,
    claims: ["CC-42", "CC-56"],
  },
  PostCompact: {
    moment: "compact_after",
    role: "observe",
    matcher: "trigger",
    permissionMode: false,
    model: false,
    contextWindow: false,
    claims: ["CC-56"],
  },
  SessionEnd: {
    moment: "session_end",
    role: "observe",
    matcher: "reason",
    permissionMode: false,
    model: false,
    contextWindow: false,
    claims: ["CC-43", "X-27@claude"],
  },
} as const satisfies Record<string, EventFacts>;

export type ClaudeEvent = keyof typeof EVENTS;

/** SessionStart also fires after a compaction, with source `compact`. */
export const COMPACT_SESSION_START = { claims: ["X-26@claude"], moment: "compact_after" } as const;

/** Claude Code events with no Pi moment; handlers for them are reported, not run. */
export const UNBOUND_EVENTS = {
  claims: ["CC-16"],
  names: [
    "Setup",
    "InstructionsLoaded",
    "UserPromptExpansion",
    "PreSkillShellCommand",
    "MessageDisplay",
    "PermissionRequest",
    "PermissionDenied",
    "PostToolBatch",
    "Notification",
    "SubagentStart",
    "SubagentStop",
    "TaskCreated",
    "TaskCompleted",
    "TeammateIdle",
    "ConfigChange",
    "CwdChanged",
    "DirectoryAdded",
    "FileChanged",
    "WorktreeCreate",
    "WorktreeRemove",
    "PreModelSwitch",
    "PostModelSwitch",
    "Elicitation",
    "ElicitationResult",
  ],
} as const;

/** Pi start reasons (and `compact`) as Claude SessionStart sources. */
export const SESSION_SOURCES = {
  claims: ["X-26@claude"],
  map: {
    startup: "startup",
    reload: "resume",
    new: "clear",
    resume: "resume",
    fork: "fork",
    compact: "compact",
  },
} as const;

/** Pi shutdown reasons as Claude SessionEnd reasons. */
export const END_REASONS = {
  claims: ["X-27@claude"],
  map: {
    quit: "prompt_input_exit",
    reload: "other",
    new: "clear",
    resume: "resume",
    fork: "other",
  },
} as const;

/** Pi compaction reasons as Claude triggers. */
export const COMPACT_TRIGGERS = {
  claims: ["X-28@claude"],
  map: { manual: "manual", threshold: "auto", overflow: "auto" },
} as const;

/** StopFailure error types by HTTP status; anything else is `unknown`. */
export const STOP_FAILURE = {
  claims: ["X-30@claude", "CC-54"],
  byStatus: { 429: "rate_limit", 529: "server_error" } as Readonly<Record<number, string>>,
  fallback: "unknown",
} as const;

export const INTERRUPT = {
  claims: ["CC-55", "X-25@claude"],
  /** Pi interrupt causes that fire Interrupt, with the source and reason sent. */
  causes: {
    user: { source: "user", reason: "stop" },
    "hook-halt": { source: "system", reason: "other" },
  } as Readonly<Record<string, { source: string; reason: string }>>,
  viaTerminal: "terminal",
  viaClient: "client",
  /** The Pi mode whose interrupts come from a client rather than the terminal. */
  clientMode: "rpc",
} as const;

export const PAYLOAD = {
  claims: ["CC-27", "CC-29", "CC-32"],
  permissionMode: "default",
} as const;

export const TIMEOUTS = {
  claims: ["CC-43", "X-22@claude"],
  defaultSeconds: 600,
  perEventSeconds: { UserPromptSubmit: 30, Interrupt: 30 } as Readonly<Record<string, number>>,
  sessionEndBudgetMs: 1500,
  sessionEndMaxMs: 60_000,
  sessionEndEnv: "CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS",
} as const;

export const CONTINUATION = {
  claims: ["CC-40", "X-29@claude", "CC-51"],
  defaultCap: 8,
  env: "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP",
  /** A cap of 0 turns the cap off. */
  disabledValue: 0,
  reset: "tool-call",
} as const;

export const OUTPUT = {
  claims: ["X-15@claude", "CC-56"],
  textCap: 10_000,
  truncationMarker: "\n[truncated: Claude Code caps hook output at 10,000 characters]",
  outputLimitBytes: 8 * 1024 * 1024,
} as const;

export const ENV = {
  claims: ["CC-44", "X-16@claude"],
  projectDir: "CLAUDE_PROJECT_DIR",
  envFile: "CLAUDE_ENV_FILE",
  removed: ["CLAUDE_CODE_OAUTH_TOKEN"],
  /** The OpenTelemetry exporter variables. */
  removedPattern: /^OTEL_(?:\w+_)?EXPORTER/,
  gitBashPath: "CLAUDE_CODE_GIT_BASH_PATH",
  gitBashDefault: "C:\\Program Files\\Git\\bin\\bash.exe",
  powershell: { win32: "powershell.exe", other: "pwsh" },
  powershellArgs: ["-NoProfile", "-NonInteractive", "-Command"],
} as const;

/** Pi tool names and the Claude tool each is shown as. */
export const TOOLS = {
  claims: ["CC-19", "CC-21", "CC-22", "CC-23", "CC-24", "CC-25", "CC-26", "CC-59", "X-31@claude"],
  bash: "Bash",
  powershell: "PowerShell",
  read: "Read",
  edit: "Edit",
  write: "Write",
  grep: "Grep",
  find: "Glob",
  ls: "Bash",
  mcpPrefix: "mcp__",
  mcpSeparator: "__",
  /** On Windows, shell hooks match `PowerShell` as well. */
  win32ShellNames: ["Bash", "PowerShell"],
} as const;

export const STANDARD_MATCHER: MatcherGrammar = {
  matchAll: ["", "*"],
  exact: { alphabet: /^[A-Za-z0-9_\- ,|]+$/, separators: /[|,]/, trimNames: true },
  anchor: "none",
  flags: "",
};

/** FileChanged and StopFailure: only letters, digits, `_` and `|` are exact. */
export const NARROW_MATCHER: MatcherGrammar = {
  matchAll: ["", "*"],
  exact: { alphabet: /^[A-Za-z0-9_|]+$/, separators: /\|/, trimNames: false },
  anchor: "none",
  flags: "",
};

export const MATCHERS = { claims: ["CC-18"], narrowEvents: ["StopFailure"] } as const;

export const REPLY = {
  claims: ["CC-33", "CC-34", "CC-35", "CC-37", "X-33@claude"],
  blockingExit: 2,
  specificKey: "hookSpecificOutput",
  eventField: "hookEventName",
  /** Events whose output and exit code are ignored. */
  ignored: ["StopFailure", "Interrupt"],
  /** Events that discard `continue` and `systemMessage`. */
  discardControl: ["PreCompact", "PostCompact", "SessionEnd", "StopFailure", "Interrupt"],
  /** Events that add plain-text stdout as context. */
  plainContext: ["UserPromptSubmit", "SessionStart"],
  /** Events whose exit 2 only shows stderr to the user. */
  stderrToUser: ["SessionStart", "PostCompact", "SessionEnd"],
} as const;

const UNIVERSAL: Readonly<Record<string, FieldType>> = {
  continue: "boolean",
  stopReason: "string",
  suppressOutput: "boolean",
  systemMessage: "string",
  terminalSequence: "string",
  decision: "string",
  reason: "string",
  hookSpecificOutput: "object",
};

const SPECIFIC = ["hookSpecificOutput"] as const;
const at = (key: string) => [...SPECIFIC, key];

const TOP_BLOCK: DecisionField = {
  path: ["decision"],
  values: { block: "block" },
  otherwise: "failure",
  reason: [["reason"]],
  requireReason: false,
};

function fieldSet(
  partial: Partial<FieldSet> & Pick<FieldSet, "decisions" | "context" | "extract">,
): FieldSet {
  return {
    keys: UNIVERSAL,
    specificKeys: {},
    unknownKeys: "ignore",
    specific: { key: "hookSpecificOutput", eventField: "hookEventName", mismatch: "ignore" },
    halt: { path: ["continue"], equals: false, reason: [["stopReason"]] },
    messages: [["systemMessage"]],
    ...partial,
  };
}

/** Which reply fields each event reads, and what they mean. */
export const FIELDS: Readonly<Record<ClaudeEvent, FieldSet>> = {
  PreToolUse: fieldSet({
    specificKeys: {
      permissionDecision: "string",
      permissionDecisionReason: "string",
      updatedInput: "any",
      additionalContext: "string",
    },
    decisions: [
      {
        path: at("permissionDecision"),
        values: { allow: "allow", deny: "block", ask: "ask", defer: "block" },
        otherwise: "failure",
        reason: [at("permissionDecisionReason")],
        requireReason: false,
      },
      {
        path: ["decision"],
        values: { approve: "allow", block: "block" },
        otherwise: "failure",
        reason: [["reason"]],
        requireReason: false,
      },
    ],
    context: [at("additionalContext")],
    extract: { updatedInput: at("updatedInput") },
  }),
  PostToolUse: fieldSet({
    specificKeys: {
      additionalContext: "string",
      updatedToolOutput: "any",
      updatedMCPToolOutput: "any",
      classifierContext: "string",
    },
    decisions: [TOP_BLOCK],
    context: [at("additionalContext")],
    extract: {
      updatedToolOutput: at("updatedToolOutput"),
      updatedMCPToolOutput: at("updatedMCPToolOutput"),
    },
  }),
  PostToolUseFailure: fieldSet({
    specificKeys: { additionalContext: "string" },
    decisions: [TOP_BLOCK],
    context: [at("additionalContext")],
    extract: {},
  }),
  UserPromptSubmit: fieldSet({
    specificKeys: {
      additionalContext: "string",
      sessionTitle: "string",
      suppressOriginalPrompt: "boolean",
    },
    decisions: [TOP_BLOCK],
    context: [at("additionalContext")],
    extract: {},
  }),
  Stop: fieldSet({
    specificKeys: { additionalContext: "string" },
    decisions: [TOP_BLOCK],
    context: [at("additionalContext")],
    extract: {},
  }),
  SessionStart: fieldSet({
    specificKeys: {
      additionalContext: "string",
      initialUserMessage: "string",
      sessionTitle: "string",
      watchPaths: "array",
      reloadSkills: "boolean",
    },
    decisions: [],
    halt: undefined,
    context: [at("additionalContext")],
    extract: {},
  }),
  PreCompact: fieldSet({
    decisions: [TOP_BLOCK],
    halt: undefined,
    messages: [],
    context: [],
    extract: {},
  }),
  PostCompact: fieldSet({ decisions: [], halt: undefined, messages: [], context: [], extract: {} }),
  SessionEnd: fieldSet({ decisions: [], halt: undefined, messages: [], context: [], extract: {} }),
  StopFailure: fieldSet({ decisions: [], halt: undefined, messages: [], context: [], extract: {} }),
  Interrupt: fieldSet({ decisions: [], halt: undefined, messages: [], context: [], extract: {} }),
};

export const GOALS = {
  claims: ["CC-45", "CC-46", "CC-47", "CC-48", "CC-49", "CC-50"],
  projectsDir: "projects",
  projectDirNameEnv: "CLAUDE_CODE_PROJECT_DIR_NAME",
  keyLimit: 200,
  /** Rosetta's own bound on transcripts read per import, newest first. */
  scanLimit: 60,
  command: "goal",
  clearCommand: "clear",
  clearAliases: ["clear", "stop", "off", "reset", "none", "cancel"],
  achievedText: "Goal achieved",
  /** A limit in the goal's own condition ended it; its work may be unfinished. */
  stopRuleText: "Goal ended by its own stop rule",
  failedText: "Goal failed",
} as const;

/** Upstream features rosetta does not import (D6), reported as diagnostics. */
export const DECLINED = {
  claims: ["CC-57", "CC-2", "CC-9", "CC-13"],
  managedMemory: "managed CLAUDE.md files are not imported",
  managedSkills: "managed-directory skills are not imported",
  plugins: "plugin skills, commands, hooks and MCP servers are not imported",
  promptHooks: "prompt and agent hooks are not run",
} as const;
