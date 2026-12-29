import type { MatcherGrammar } from "../common/matcher.js";
import type { DecisionField, FieldSet, FieldType } from "../common/output.js";
import type { BindingRole, Moment } from "../types.js";

export const target = {
  product: "Claude Code",
  version: "2.1.358",
  docsRetrieved: "2026-12-28",
} as const;

export const HOME = {
  claims: ["CC-1"],
  /** Read from managed settings' env block first (the last managed file that sets it wins), then the process environment. */
  variable: "CLAUDE_CONFIG_DIR",
  defaultDir: ".claude",
  /** With the variable set, the user config file moves inside the home; otherwise it sits beside it in `~`. */
  configFile: ".claude.json",
} as const;

export const MEMORY = {
  claims: ["CC-2", "CC-4", "CC-8", "CC-58", "X-2@claude", "X-5@claude"],
  userFile: "CLAUDE.md",
  /** In the managed settings directory; loads before user and project files and cannot be excluded. */
  managedFile: "CLAUDE.md",
  /** Managed CLAUDE.md content inline in a managed settings file. */
  managedKey: "claudeMd",
  projectFiles: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"],
  /** Loads after the directory's rules. */
  localFile: "CLAUDE.local.md",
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

export const EXTERNAL_IMPORTS = {
  claims: ["CC-8"],
  /** Per project in Claude's config file, under `projects.<path>`. */
  projectsKey: "projects",
  approvedKey: "hasClaudeMdExternalIncludesApproved",
  shownKey: "hasClaudeMdExternalIncludesWarningShown",
  title: "Allow external CLAUDE.md file imports?",
  body: "This project's CLAUDE.md or .claude/rules imports files outside the current working directory. Never allow this for third-party repositories.",
  listLabel: "External imports:",
  skipped: (from: string) =>
    `external import from ${from} not loaded: external imports are not approved for this project`,
  skippedRule:
    "symlinked rule outside the working directory not loaded: external imports are not approved for this project",
  skippedPathsRule:
    "symlinked rule outside the working directory not loaded: with external imports approved, only rules without paths load",
} as const;

export const NESTED_MEMORY = {
  claims: ["CC-4"],
  files: ["CLAUDE.md", "CLAUDE.local.md"],
  agentsFile: "AGENTS.md",
  pathTools: ["read", "write", "edit"],
  readTool: "read",
  shellTool: "bash",
  /** Characters of an on-demand file Claude receives: 40,000 up to a 200K window; at 1M, 200,000 on Opus 4.6 and Sonnet 4.6 and 150,000 on later models. */
  sizeLimit: {
    largeWindowTokens: 1_000_000,
    small: 40_000,
    large: 150_000,
    earlierLarge: 200_000,
    earlierModels: /claude-(?:opus|sonnet)-4-6(?!\d)/,
  },
  bashViews: {
    files: ["cat", "nl", "bat", "batcat", "head", "tail"],
    search: ["grep", "egrep", "fgrep", "rg"],
    sed: "sed",
    sedScript: /^\d+(,\d+)?p$/,
    valueOptions: ["-n", "-c", "-e", "-f", "-m", "-A", "-B", "-C", "-g", "-t"],
    patternOptions: ["-e", "-f"],
    disqualified: /[|<>;&`\n]|\$\(/,
    /** Line numbers nl, cat -n and grep -n put before a line of the file. */
    linePrefix: /^\s*\d+(?:\t|[:-])/,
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
  nameKey: "name",
  descriptionKey: "description",
  disableModelKey: "disable-model-invocation",
  qualifierSeparator: ":",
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
} as const;

export const INJECTION = {
  claims: ["X-10@claude"],
  /** `!` at the start of a line or after whitespace, then a backquoted command. */
  inline: /(^|\s)!`([^`\n]+)`/gm,
  block: /```!\s*\n([\s\S]*?)\n?```/g,
  tool: "Bash",
  allowedToolsKey: "allowed-tools",
  allowedToolsSplit: /[\s,]+(?![^(]*\))/,
  permissionsKey: "permissions",
  allowKey: "allow",
  denyKey: "deny",
  askKey: "ask",
  disableKey: "disableSkillShellExecution",
  disabledText: "[shell command execution disabled by policy]",
  permissionFailed: "Shell command permission check failed for pattern",
  commandFailed: "Shell command failed for pattern",
  /** Commands whose exit code 1 the Bash tool counts as a normal result. */
  exitOneCommands: [
    "grep",
    "rg",
    "egrep",
    "fgrep",
    "find",
    "diff",
    "test",
    "[",
    "git diff",
    "git grep",
  ],
  shell: "bash",
  timeoutMs: 120_000,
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
  envKey: "env",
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
    statusMessage: "statusMessage",
  },
  runnableType: "command",
  otherTypes: ["http", "mcp_tool", "prompt", "agent"],
  failClosedTypes: ["http", "mcp_tool"],
  shells: ["bash", "powershell"],
  failClosedValue: "block",
  onFailureIgnored: ["Stop"],
  asyncIgnored: ["Interrupt"],
  /** On Windows without Git Bash, a shell-form hook on these events with onFailure unset blocks when it fails. */
  withoutGitBash: {
    events: ["PreToolUse"],
    reason:
      "blocking because Git Bash wasn't found, so only exit code 0 or 2 counts as this hook's verdict.",
  },
  /** Events where `if` is evaluated; a handler with `if` never runs on any other event. */
  ifEvents: ["PreToolUse", "PostToolUse", "PostToolUseFailure"],
  placeholders: ["CLAUDE_PROJECT_DIR"],
} as const;

export const CONDITION = {
  claims: ["CC-20"],
  commandTools: ["Bash", "PowerShell", "Monitor"],
  pathTools: ["Read", "Edit", "Write", "NotebookEdit"],
  patternTools: ["Grep", "Glob"],
  /** A path pattern starting with it is a gitignore negation, which carves nothing out of a rule listed first. */
  negation: "!",
  /** A tool-name glob counts only after a glob-free `mcp__<server>__` prefix, as in allow rules. */
  toolGlobPrefix: /^mcp__.+?__/,
} as const;

export const SPAWN = {
  claims: ["X-14@claude"],
  posixShell: "sh",
  bashArgs: ["-c"],
} as const;

export type MatcherValue = "tool" | "source" | "reason" | "trigger" | "error" | "none";

export interface EventFacts {
  moment: Moment;
  role: BindingRole;
  matcher: MatcherValue;
  permissionMode: boolean;
  model: boolean;
  contextWindow: boolean;
  effort: boolean;
  claims: readonly string[];
}

export const EVENTS = {
  SessionStart: {
    moment: "session_start",
    role: "session-context",
    matcher: "source",
    permissionMode: false,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["X-26@claude", "CC-28"],
  },
  UserPromptSubmit: {
    moment: "prompt",
    role: "prompt-gate",
    matcher: "none",
    permissionMode: true,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["CC-41"],
  },
  PreToolUse: {
    moment: "tool_call",
    role: "tool-gate",
    matcher: "tool",
    permissionMode: true,
    model: true,
    contextWindow: true,
    effort: true,
    claims: ["CC-35", "CC-37", "CC-28"],
  },
  PostToolUse: {
    moment: "tool_result",
    role: "tool-result",
    matcher: "tool",
    permissionMode: true,
    model: true,
    contextWindow: true,
    effort: true,
    claims: ["CC-29", "CC-30", "CC-38", "CC-28"],
  },
  PostToolUseFailure: {
    moment: "tool_result",
    role: "tool-result",
    matcher: "tool",
    permissionMode: true,
    model: true,
    contextWindow: true,
    effort: true,
    claims: ["CC-31", "CC-28"],
  },
  Stop: {
    moment: "settle",
    role: "stop-gate",
    matcher: "none",
    permissionMode: true,
    model: true,
    contextWindow: true,
    effort: true,
    claims: ["CC-40", "CC-51", "CC-28"],
  },
  StopFailure: {
    moment: "settle",
    role: "observe",
    matcher: "error",
    permissionMode: false,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["CC-54", "X-30@claude"],
  },
  Interrupt: {
    moment: "interrupt",
    role: "observe",
    matcher: "source",
    permissionMode: true,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["CC-55", "X-25@claude"],
  },
  PreCompact: {
    moment: "compact_before",
    role: "compact-gate",
    matcher: "trigger",
    permissionMode: false,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["CC-42", "CC-56"],
  },
  PostCompact: {
    moment: "compact_after",
    role: "observe",
    matcher: "trigger",
    permissionMode: false,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["CC-56"],
  },
  SessionEnd: {
    moment: "session_end",
    role: "observe",
    matcher: "reason",
    permissionMode: false,
    model: false,
    contextWindow: false,
    effort: false,
    claims: ["CC-43", "X-27@claude"],
  },
} as const satisfies Record<string, EventFacts>;

export type ClaudeEvent = keyof typeof EVENTS;

export const ASYNC_START = {
  claims: ["X-21@claude"],
  /** Sources after which an async SessionStart hook's unchanged text is delivered again. */
  redeliverAfter: ["compact", "clear"],
} as const;

export const COMPACT_SESSION_START = { claims: ["X-26@claude"], moment: "compact_after" } as const;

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

export const END_REASONS = {
  claims: ["X-27@claude", "CC-32"],
  map: {
    quit: "prompt_input_exit",
    reload: "other",
    new: "clear",
    resume: "resume",
    fork: "other",
  },
  /** A print-mode run that ends by finishing its prompt, as `claude -p` does. */
  printQuit: "other",
  fallback: "other",
} as const;

export const COMPACT_TRIGGERS = {
  claims: ["X-28@claude"],
  map: { manual: "manual", threshold: "auto", overflow: "auto" },
} as const;

export const STOP_FAILURE = {
  claims: ["X-30@claude", "CC-54"],
  /** Provider error-body types, matched to the documented error type of the same name. */
  byErrorType: {
    rate_limit_error: "rate_limit",
    overloaded_error: "server_error",
    api_error: "server_error",
    timeout_error: "server_error",
    authentication_error: "authentication_failed",
    billing_error: "billing_error",
    invalid_request_error: "invalid_request",
    request_too_large: "invalid_request",
  } as Readonly<Record<string, string>>,
  byStatus: {
    400: "invalid_request",
    401: "authentication_failed",
    402: "billing_error",
    413: "invalid_request",
    429: "rate_limit",
    500: "server_error",
    502: "server_error",
    503: "server_error",
    504: "server_error",
    529: "server_error",
  } as Readonly<Record<number, string>>,
  outputLimitStop: "length",
  outputLimit: "max_output_tokens",
  fallback: "unknown",
} as const;

export const INTERRUPT = {
  claims: ["CC-55", "X-25@claude"],
  causes: {
    user: { source: "user", reason: "stop" },
    "hook-halt": { source: "system", reason: "other" },
  } as Readonly<Record<string, { source: string; reason: string }>>,
  viaTerminal: "terminal",
  viaClient: "client",
  clientMode: "rpc",
} as const;

export const PAYLOAD = {
  claims: ["CC-27", "CC-29", "CC-32", "X-31@claude"],
  permissionMode: "default",
  mcpSource: "dynamic",
  effortLevels: ["low", "medium", "high", "xhigh", "max"],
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
  disabledValue: 0,
  reset: "tool-call",
} as const;

export const OUTPUT = {
  claims: ["X-15@claude", "CC-56"],
  textCap: 10_000,
  previewChars: 2_000,
  savedDir: "rosetta-claude-hook-output",
  savedNote: (length: number, path: string) =>
    `[Hook output of ${length} characters exceeds Claude Code's 10,000-character cap; saved to ${path}. Preview of the first 2,000 characters:]`,
  truncationMarker: "\n[truncated: Claude Code caps hook output at 10,000 characters]",
  outputLimitBytes: 8 * 1024 * 1024,
} as const;

export const WORDING = {
  claims: ["CC-68", "CC-33", "CC-35", "CC-39", "CC-40"],
  stderrReason: (command: string, stderr: string) => `[${command}]: ${stderr}`,
  toolError: (event: string, tool: string, reason: string) =>
    `${event}:${tool} hook error: ${reason}`,
  toolBlocking: (event: string, tool: string, command: string, reason: string) =>
    `${event}:${tool} hook blocking error from command: "${command}": ${reason}`,
  context: (hook: string, text: string) => `${hook} hook additional context: ${text}`,
  plainStdout: (hook: string, text: string) => `${hook} hook success: ${text}`,
  plainStdoutEvents: ["UserPromptSubmit", "SessionStart"],
  /** Events whose plain-stdout label names the start source, as `SessionStart:startup`. */
  plainStdoutSourced: ["SessionStart"],
  stopFeedback: (text: string, kind: "block" | "context") =>
    kind === "block"
      ? `Stop hook feedback:\n${text}`
      : `<system-reminder>\nStop hook additional context: ${text}\n</system-reminder>`,
  deferred: "PreToolUse hook deferred the tool call",
} as const;

export const ENV = {
  claims: ["CC-44", "X-16@claude", "CC-27"],
  projectDir: "CLAUDE_PROJECT_DIR",
  envFile: "CLAUDE_ENV_FILE",
  effort: "CLAUDE_EFFORT",
  removed: ["CLAUDE_CODE_OAUTH_TOKEN"],
  removedPattern: /^OTEL_(?:\w+_)?EXPORTER/,
  gitBashPath: "CLAUDE_CODE_GIT_BASH_PATH",
  gitBashDefault: "C:\\Program Files\\Git\\bin\\bash.exe",
  powershell: { win32: "powershell.exe", other: "pwsh" },
  powershellArgs: ["-NoProfile", "-NonInteractive", "-Command"],
} as const;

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
  win32ShellNames: ["Bash", "PowerShell"],
  /** The text Pi's bash tool returns for a command that printed nothing. */
  piEmptyOutput: "(no output)",
  /** The text Pi's grep tool returns when nothing matched. */
  piNoMatches: "No matches found",
  /** Unchanged lines around each change in Write and Edit structuredPatch hunks. */
  patchContext: 3,
  /** Commands Claude Code expects to print nothing; a Bash call is marked when every part starts with one. */
  quietCommands: [
    "mkdir",
    "cp",
    "mv",
    "rm",
    "rmdir",
    "touch",
    "chmod",
    "chgrp",
    "chown",
    "ln",
    "cd",
    "export",
    "unset",
    "wait",
  ],
  quietSeparators: /&&|\|\||;|\|&?|(?<![<>])&(?!>)/,
} as const;

export const STANDARD_MATCHER: MatcherGrammar = {
  matchAll: ["", "*"],
  exact: { alphabet: /^[A-Za-z0-9_\- ,|]+$/, separators: /[|,]/, trimNames: true },
  anchor: "none",
  flags: "",
};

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
  ignored: ["StopFailure", "Interrupt"],
  discardControl: ["PreCompact", "PostCompact", "SessionEnd", "StopFailure", "Interrupt"],
  plainContext: ["UserPromptSubmit", "SessionStart"],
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
    extract: { updatedInput: at("updatedInput"), permissionDecision: at("permissionDecision") },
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
  scanLimit: 60,
  command: "goal",
  clearCommand: "clear",
  clearAliases: ["clear", "stop", "off", "reset", "none", "cancel"],
  achievedText: "Goal achieved",
  stopRuleText: "Goal ended by its own stop rule",
  failedText: "Goal failed",
} as const;

export const DECLINED = {
  claims: ["CC-57", "CC-13"],
  plugins: "plugin skills, commands, hooks and MCP servers are not imported",
  promptHooks: "prompt and agent hooks are not run",
  pluginAgents: "plugin subagents are not imported",
} as const;

export const AGENTS = {
  claims: ["CC-60", "CC-61"],
  userDir: "agents",
  projectDir: ".claude/agents",
  extension: ".md",
  nameKey: "name",
  descriptionKey: "description",
  nameMax: 256,
  namePrefixRefused: "-",
  nameCharacterRefused: ":",
  envLayers: ["managed", "user"],
} as const;

export const AGENT_TOOLS = {
  claims: ["CC-62", "CC-19", "PI-21"],
  toolsKey: "tools",
  deniedKey: "disallowedTools",
  split: /,(?![^(]*\))/,
  specifier: "(",
  piTools: {
    Read: ["read"],
    Edit: ["edit"],
    MultiEdit: ["edit"],
    Write: ["write"],
    Bash: ["bash", "ls"],
    PowerShell: ["powershell"],
    Grep: ["grep"],
    Glob: ["find"],
  } as Readonly<Record<string, readonly string[]>>,
  inherited: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  agentTools: ["Agent", "Task"],
  mcpPrefix: "mcp__",
} as const;

export const AGENT_MODELS = {
  claims: ["CC-63", "PI-48"],
  key: "model",
  inherit: "inherit",
  providers: ["anthropic"],
  aliases: {
    opus: { family: /^claude-opus-(\d+(?:-\d+)*)$/, env: "ANTHROPIC_DEFAULT_OPUS_MODEL" },
    sonnet: { family: /^claude-sonnet-(\d+(?:-\d+)*)$/, env: "ANTHROPIC_DEFAULT_SONNET_MODEL" },
    haiku: { family: /^claude-haiku-(\d+(?:-\d+)*)$/, env: "ANTHROPIC_DEFAULT_HAIKU_MODEL" },
    fable: { family: /^claude-fable-(\d+(?:-\d+)*)$/, env: "ANTHROPIC_DEFAULT_FABLE_MODEL" },
  } as Readonly<Record<string, { family: RegExp; env: string }>>,
  defaultEnv: "CLAUDE_CODE_SUBAGENT_MODEL",
  forceEnv: "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  forceOn: "1",
} as const;

export const AGENT_EFFORT = {
  claims: ["CC-64", "PI-38"],
  key: "effort",
  levels: {
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  } as Readonly<Record<string, "low" | "medium" | "high" | "xhigh" | "max">>,
  overrideEnv: "CLAUDE_CODE_EFFORT_LEVEL",
  defaultEnv: "CLAUDE_CODE_SUBAGENT_EFFORT",
} as const;

export const AGENT_SETTINGS = {
  claims: ["CC-65"],
  unsupported: {
    permissionMode: "permission mode",
    maxTurns: "turn limit",
    autoCompactWindow: "auto-compact window",
    skills: "preloaded skills",
    mcpServers: "MCP servers",
    hooks: "hooks",
    memory: "persistent memory",
    background: "background",
    omitClaudeMd: "omitClaudeMd",
    isolation: "worktree isolation",
    color: "color",
    experimental: "experimental options",
  } as Readonly<Record<string, string>>,
  agentTool: "Agent tool",
  mcpTools: "MCP tools",
} as const;

export const AGENT_DENY = {
  claims: ["CC-66"],
  permissionsKey: "permissions",
  denyKey: "deny",
  tools: ["Agent", "Task"],
} as const;
