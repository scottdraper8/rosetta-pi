import type { MatcherGrammar } from "../common/matcher.js";
import type { BindingRole, Moment } from "../types.js";

export const target = {
  product: "Grok Build",
  version: "2.0.30",
  docsRetrieved: "2026-12-28",
  route: "daemon",
} as const;

export const HOME = {
  claims: ["GK-1"],
  variable: "GROK_HOME",
  defaultDir: ".grok",
} as const;

export const WORKSPACE = {
  claims: ["GK-6", "X-1@grok", "X-2@grok", "GK-25"],
  repoMarker: { name: ".git", dirMustContain: "HEAD" },
  /** Shared temporary directories: launched in one, or with a repo at or above one, nothing is read from the project. */
  tempDirs: ["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp"],
  tempEnv: ["TMPDIR"],
  gitFilePrefix: "gitdir:",
  gitConfig: "config",
  commonDirFile: "commondir",
  worktreeKey: { section: "core", key: "worktree" },
  safeDirectoryKey: { section: "safe", key: "directory" },
  systemGitConfig: "/etc/gitconfig",
  systemGitConfigEnv: "GIT_CONFIG_SYSTEM",
  noSystemGitConfigEnv: "GIT_CONFIG_NOSYSTEM",
  globalGitConfigEnv: "GIT_CONFIG_GLOBAL",
  globalGitConfigs: [".gitconfig"],
  xdgConfigEnv: "XDG_CONFIG_HOME",
  xdgGitConfig: "git/config",
  xdgDefaultDir: ".config",
  sudoUidEnv: "SUDO_UID",
} as const;

export const RULES = {
  claims: ["GK-2"],
  contextFiles: ["Agents.md", "Claude.md", "CLAUDE.md", "CLAUDE.local.md", "AGENT.md", "AGENTS.md"],
  userDir: "rules",
  projectDir: ".grok/rules",
  extension: ".md",
  extraDirsTable: "paths",
  extraDirsKey: "extra_rule_dirs",
  declined: [
    ".claude/CLAUDE.md",
    ".claude/CLAUDE.local.md",
    ".claude/rules",
    ".cursor/rules",
    ".cursorrules",
  ],
  declinedHome: [
    ".claude/rules",
    ".cursor/rules",
    ...[".claude", ".cursor"].flatMap((dir) =>
      ["Agents.md", "Claude.md", "CLAUDE.md", "CLAUDE.local.md", "AGENT.md", "AGENTS.md"].map(
        (name) => `${dir}/${name}`,
      ),
    ),
  ],
} as const;

export const SKILLS = {
  claims: ["GK-3", "GK-80", "X-8@grok"],
  file: "SKILL.md",
  projectDirs: [".grok/skills", ".agents/skills"],
  userDir: "skills",
  agentsHomeDir: ".agents/skills",
  maxDepth: 6,
  declined: [".claude/skills", ".cursor/skills"],
  pathsTable: "skills",
  pathsKey: "paths",
  ignoreKey: "ignore",
  disabledKey: "disabled",
  bundledDir: "bundled/skills",
  managedDir: "managed-skills",
} as const;

export const COMMANDS = {
  claims: ["GK-4", "X-9@grok", "X-10@grok"],
  projectDirs: [".grok/commands", ".agents/commands"],
  userDir: "commands",
  agentsHomeDir: ".agents/commands",
  extension: ".md",
  nameKey: "name",
  descriptionKey: "description",
  validName: /^[a-z0-9-]{1,64}$/,
  declined: [".claude/commands", ".cursor/commands"],
  /** `$N` past this many words beyond the argument count stays literal. */
  positionalSlack: 20,
  appendUnused: "\n\n**ARGUMENTS:** ",
  skillDirVariables: ["SKILL_DIR", "CLAUDE_SKILL_DIR"],
  sessionVariables: ["SESSION_ID", "CLAUDE_SESSION_ID"],
} as const;

export const CONFIG = {
  claims: ["GK-2", "GK-3", "GK-41", "GK-42"],
  file: "config.toml",
} as const;

export const AGENTS = {
  claims: ["GK-38", "GK-39", "GK-43", "GK-79"],
  projectDir: ".grok/agents",
  userDir: "agents",
  bundledDir: "bundled/agents",
  extension: ".md",
  declined: [".claude/agents"],
  builtinNames: ["general-purpose", "explore", "plan"],
  nameKey: "name",
  descriptionKey: "description",
  enums: {
    effort: ["low", "medium", "high", "xhigh", "max"],
    promptMode: ["extend", "full"],
    permissionMode: ["default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan"],
    isolation: ["none", "worktree"],
    memory: ["user", "project", "local"],
  } as Readonly<Record<string, readonly string[]>>,
  booleans: ["discoverSkills", "inheritSkills", "agentsMd", "injectDefaultTools", "background"],
  maxTurnsKey: "maxTurns",
  hooksKey: "hooks",
  mcpInheritanceKey: "mcpInheritance",
  mcpInheritanceWords: ["all", "none"],
  mcpInheritanceLists: ["named", "except"],
  present: {
    toolConfig: "custom toolset",
    maxTurns: "max turns",
    background: "background default",
    color: "color",
    initialPrompt: "initial prompt",
    hooks: "hooks",
    memory: "memory",
    completionRequirement: "completion requirement",
    toolOverrides: "tool overrides",
    userMessageTemplate: "user message template",
  } as Readonly<Record<string, string>>,
  nonEmpty: { skills: "skills preload", mcpServers: "MCP servers" } as Readonly<
    Record<string, string>
  >,
  whenFalse: {
    discoverSkills: "skill discovery off",
    inheritSkills: "parent skills not inherited",
    agentsMd: "project instructions off",
    injectDefaultTools: "curated toolset",
  } as Readonly<Record<string, string>>,
  defaults: {
    promptMode: "extend",
    permissionMode: "default",
    isolation: "none",
    mcpInheritance: "all",
  } as Readonly<Record<string, string>>,
} as const;

export const AGENT_TOOLS = {
  claims: ["GK-40"],
  toolsKey: "tools",
  deniedKey: "disallowedTools",
  capabilityKey: "capabilityMode",
  namespace: "GrokBuild:",
  tokenizer: /(?:agent|task)\([^)]*\)|[^,]+/gi,
  spawnDirective: /^(?:agent|task)(?:\([^)]*\))?$/i,
  mcpPrefix: "mcp__",
  native: {
    hashline_read: ["read"],
    hashline_edit: ["edit"],
    hashline_grep: ["grep"],
    glob: ["find", "ls"],
  } as Readonly<Record<string, readonly string[]>>,
  vendor: {
    Read: ["read"],
    Skill: ["read"],
    Write: ["write"],
    Edit: ["edit"],
    MultiEdit: ["edit"],
    NotebookEdit: ["edit"],
    Bash: ["bash"],
    PowerShell: ["bash"],
    Grep: ["grep"],
    Glob: ["find", "ls"],
    LS: ["find", "ls"],
  } as Readonly<Record<string, readonly string[]>>,
  withoutPi: [
    "web_search",
    "web_fetch",
    "todo_write",
    "ask_user_question",
    "lsp",
    "search_tool",
    "use_tool",
    "spawn_subagent",
    "task",
    "get_task_output",
    "kill_task",
    "wait_tasks",
    "get_command_or_subagent_output",
    "get_terminal_command_output",
    "kill_command_or_subagent",
    "kill_terminal_command",
    "scheduler_create",
    "scheduler_delete",
    "scheduler_list",
    "monitor",
    "update_goal",
    "workflow",
    "skill",
    "enter_plan_mode",
    "exit_plan_mode",
    "Delete",
    "image_gen",
    "image_edit",
    "image_to_video",
    "reference_to_video",
    "send_feedback",
    "LSP",
    "WebSearch",
    "WebFetch",
    "DeployApp",
    "TodoWrite",
    "AskUserQuestion",
    "TaskOutput",
    "BashOutput",
    "BashOutputTool",
    "AgentOutputTool",
    "TaskStop",
    "KillShell",
    "KillBash",
    "ToolSearch",
  ],
  capabilityModes: {
    "read-only": ["read", "grep", "find", "ls"],
    "read-write": ["read", "grep", "find", "ls", "edit", "write"],
    execute: ["read", "grep", "find", "ls", "bash"],
    all: ["bash", "read", "edit", "write", "grep", "find", "ls"],
  } as Readonly<Record<string, readonly string[]>>,
  capabilityAliases: {
    readonly: "read-only",
    readOnly: "read-only",
    read_only: "read-only",
    ReadOnly: "read-only",
    readwrite: "read-write",
    readWrite: "read-write",
    read_write: "read-write",
    ReadWrite: "read-write",
    Execute: "execute",
    EXECUTE: "execute",
    All: "all",
    ALL: "all",
  } as Readonly<Record<string, string>>,
} as const;

export const AGENT_MODEL = {
  claims: ["GK-41", "PI-48"],
  providers: ["xai"],
  modelKey: "model",
  effortKey: "effort",
  inherit: "inherit",
} as const;

export const SUBAGENTS = {
  claims: ["GK-42", "GK-41"],
  table: "subagents",
  enabledKey: "enabled",
  toggleTable: "toggle",
  modelsTable: "models",
  env: "GROK_SUBAGENTS",
  envOn: ["1", "true", "yes", "on", "enabled"],
  envOff: ["0", "false", "no", "off", "disabled"],
} as const;

export type GrokEvent =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "PermissionDenied"
  | "Stop"
  | "StopFailure"
  | "StopCancelled"
  | "Notification"
  | "SubagentStart"
  | "SubagentStop"
  | "PreCompact"
  | "PostCompact"
  | "SessionEnd";

interface EventFacts {
  snake: string;
  moment: Moment | undefined;
  role: BindingRole;
  timeoutMs: number;
  failClosed: boolean;
  promptId: boolean;
  matcher: "tool" | "value" | "ignored";
}

export const EVENTS: { claims: readonly string[] } & Readonly<Record<GrokEvent, EventFacts>> = {
  claims: ["GK-9", "GK-17", "GK-24", "X-25@grok", "X-28@grok", "X-30@grok", "GK-36"],
  SessionStart: {
    snake: "session_start",
    moment: "session_start",
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
  UserPromptSubmit: {
    snake: "user_prompt_submit",
    moment: "prompt",
    role: "prompt-gate",
    timeoutMs: 30_000,
    failClosed: true,
    promptId: true,
    matcher: "ignored",
  },
  PreToolUse: {
    snake: "pre_tool_use",
    moment: "tool_call",
    role: "tool-gate",
    timeoutMs: 5_000,
    failClosed: true,
    promptId: false,
    matcher: "tool",
  },
  PostToolUse: {
    snake: "post_tool_use",
    moment: "tool_result",
    role: "tool-result",
    timeoutMs: 600_000,
    failClosed: false,
    promptId: false,
    matcher: "tool",
  },
  PostToolUseFailure: {
    snake: "post_tool_use_failure",
    moment: "tool_result",
    role: "tool-result",
    timeoutMs: 600_000,
    failClosed: false,
    promptId: false,
    matcher: "tool",
  },
  PermissionDenied: {
    snake: "permission_denied",
    moment: undefined,
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: false,
    matcher: "tool",
  },
  Stop: {
    snake: "stop",
    moment: "settle",
    role: "stop-gate",
    timeoutMs: 600_000,
    failClosed: false,
    promptId: true,
    matcher: "ignored",
  },
  StopFailure: {
    snake: "stop_failure",
    moment: "settle",
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: true,
    matcher: "value",
  },
  StopCancelled: {
    snake: "stop_cancelled",
    moment: "interrupt",
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: true,
    matcher: "value",
  },
  Notification: {
    snake: "notification",
    moment: undefined,
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
  SubagentStart: {
    snake: "subagent_start",
    moment: undefined,
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
  SubagentStop: {
    snake: "subagent_stop",
    moment: undefined,
    role: "observe",
    timeoutMs: 600_000,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
  PreCompact: {
    snake: "pre_compact",
    moment: "compact_before",
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
  PostCompact: {
    snake: "post_compact",
    moment: "compact_after",
    role: "observe",
    timeoutMs: 5_000,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
  SessionEnd: {
    snake: "session_end",
    moment: "session_end",
    role: "observe",
    timeoutMs: 1_500,
    failClosed: false,
    promptId: false,
    matcher: "value",
  },
};

export const EVENT_ALIASES = {
  claims: ["GK-9"],
  names: {
    SubagentEnd: "SubagentStop",
    subagentEnd: "SubagentStop",
    subagent_end: "SubagentStop",
    beforeSubmitPrompt: "UserPromptSubmit",
    beforeShellExecution: "PreToolUse",
    beforeMCPExecution: "PreToolUse",
    beforeReadFile: "PreToolUse",
    afterShellExecution: "PostToolUse",
    afterMCPExecution: "PostToolUse",
    afterFileEdit: "PostToolUse",
    afterAgentThought: "PostToolUse",
    afterAgentResponse: "Stop",
  } as Readonly<Record<string, GrokEvent>>,
} as const;

export const TIMEOUTS = {
  claims: ["GK-24", "X-22@grok"],
  sessionEndEnv: "GROK_SESSION_END_HOOKS_TIMEOUT_MS",
  sessionEndMaxMs: 60_000,
  sessionStopBudgetMs: 1_500,
} as const;

export const SOURCES = {
  claims: ["GK-6", "GK-7", "X-11@grok", "X-19@grok"],
  hooksDir: "hooks",
  hooksPathsFile: "hooks-paths",
  disabledFile: "disabled-hooks",
  projectHooksDir: ".grok/hooks",
  extension: ".json",
  skippedSuffixes: ["~", ".swp", ".swo"],
  globalPrefix: "global",
  projectPrefix: "project",
  /** `/etc/grok` stays the system directory on every platform this module runs on. */
  layers: [
    {
      label: "requirements/system",
      dir: "system",
      file: "requirements.toml",
      scope: "managed",
      enforced: true,
      beforeTrust: true,
      tier: 5,
    },
    {
      label: "requirements/user",
      dir: "home",
      file: "requirements.toml",
      scope: "user",
      enforced: false,
      beforeTrust: false,
      tier: 3,
    },
    {
      label: "user",
      dir: "home",
      file: "config.toml",
      scope: "user",
      enforced: false,
      beforeTrust: false,
      tier: 2,
    },
    {
      label: "managed",
      dir: "home",
      file: "managed_config.toml",
      scope: "managed",
      enforced: false,
      beforeTrust: true,
      tier: 4,
    },
    {
      label: "system_managed",
      dir: "system",
      file: "managed_config.toml",
      scope: "managed",
      enforced: true,
      beforeTrust: true,
      tier: 6,
    },
  ],
  systemDir: "/etc/grok",
  hookFileTier: 1,
  /** On PostToolUse and PostToolUseFailure every non-admin tier ties with hook files. */
  adminTierFloor: 4,
} as const;

export const DECLINED_HOOKS = {
  claims: ["GK-6", "GK-34"],
  compatTable: "compat",
  compatKey: "hooks",
  claude: { vendor: "claude", files: [".claude/settings.json", ".claude/settings.local.json"] },
  cursor: { vendor: "cursor", files: [".cursor/hooks.json"] },
  team: "team_hooks.json",
} as const;

export const MANAGED_ONLY = {
  claims: ["GK-6"],
  keys: ["allow_managed_hooks_only", "allowManagedHooksOnly"],
  claudeManagedSettings: {
    darwin: "/Library/Application Support/ClaudeCode/managed-settings.json",
    linux: "/etc/claude-code/managed-settings.json",
  } as Readonly<Partial<Record<NodeJS.Platform, string>>>,
} as const;

export const FOLDER_TRUST = {
  claims: ["X-11@grok"],
  env: "GROK_FOLDER_TRUST",
  offValues: ["0", "false"],
  table: "folder_trust",
  key: "enabled",
} as const;

export const HANDLER = {
  claims: ["X-13@grok", "X-21@grok", "X-24@grok", "GK-36", "X-12@grok"],
  runType: "command",
  unsupportedTypes: ["http", "prompt"],
  failClosedKeys: ["failClosed", "fail_closed"],
  onFailureKey: "onFailure",
  onFailureBlock: "block",
  skipKey: "if",
  ignoredKeys: ["async", "asyncRewake", "shell", "statusMessage", "headers", "continueOnBlock"],
} as const;

export const ENV = {
  claims: ["GK-8", "GK-26", "GK-25", "X-16@grok", "X-14@grok"],
  event: "GROK_HOOK_EVENT",
  name: "GROK_HOOK_NAME",
  sessionId: "GROK_SESSION_ID",
  workspaceRoot: "GROK_WORKSPACE_ROOT",
  projectDir: "CLAUDE_PROJECT_DIR",
  reserved: [
    "GROK_HOOK_EVENT",
    "GROK_HOOK_NAME",
    "GROK_SESSION_ID",
    "GROK_WORKSPACE_ROOT",
    "CLAUDE_PROJECT_DIR",
  ],
  /** Grok's own credentials, never in a hook's environment. */
  removed: ["XAI_API_KEY", "GROK_AUTH_PATH", "OTEL_EXPORTER_OTLP_HEADERS"],
  win32: { PSExecutionPolicyPreference: "Bypass" },
  shell: "sh",
  shellArgs: ["-c"],
} as const;

export const WINDOWS = {
  claims: ["GK-27"],
  pathListSeparator: ";",
  pathExtEnv: "PATHEXT",
  shellEnv: "GROK_SHELL",
  gitBash: "bash",
  pwsh: "pwsh.exe",
  windowsPowerShell: "powershell.exe",
  scriptArgs: ["-ExecutionPolicy", "Bypass", "-File"],
  script: ".ps1",
  direct: [".exe", ".com"],
  batch: [".cmd", ".bat"],
  comSpecEnv: "ComSpec",
  cmd: "cmd.exe",
  cmdArgs: ["/d", "/c"],
  cannotStart: (path: string) =>
    `Windows cannot start ${path} as a program; start the command with the program that runs it`,
} as const;

export const TOOLS = {
  claims: ["GK-11", "GK-12", "GK-13", "GK-14", "GK-15", "GK-16", "X-31@grok"],
  piBuiltins: ["bash", "read", "edit", "write", "grep", "find", "ls"],
  names: {
    bash: "run_terminal_command",
    read: "read_file",
    write: "write",
    edit: "search_replace",
    grep: "grep",
    find: "list_dir",
    ls: "list_dir",
  } as Readonly<Record<string, string>>,
  aliases: {
    run_terminal_command: ["Bash", "Shell", "PowerShell"],
    read_file: ["Read"],
    write: ["Write"],
    search_replace: ["Edit", "Write", "MultiEdit", "NotebookEdit", "StrReplace", "EditNotebook"],
    grep: ["Grep"],
    list_dir: ["Glob", "LS", "List"],
  } as Readonly<Record<string, readonly string[]>>,
  mcpSeparator: "__",
  claudeMcpPrefix: "mcp__",
} as const;

export const TOOL_INPUTS = {
  claims: ["GK-12", "GK-13", "GK-14", "GK-15", "GK-16"],
  run_terminal_command: {
    command: "command",
    /** Milliseconds. */
    timeout: "timeout",
    description: "description",
    isBackground: "is_background",
    blockUntilMs: "block_until_ms",
  },
  read_file: {
    path: "target_file",
    offset: "offset",
    limit: "limit",
    pages: "pages",
    format: "format",
  },
  write: { path: "file_path", content: "content" },
  search_replace: {
    path: "file_path",
    oldString: "old_string",
    newString: "new_string",
    replaceAll: "replace_all",
  },
  grep: {
    pattern: "pattern",
    path: "path",
    glob: "glob",
    outputMode: "output_mode",
    lineNumbers: "-n",
    before: "-B",
    after: "-A",
    context: "-C",
    ignoreCase: "-i",
    type: "type",
    headLimit: "head_limit",
    multiline: "multiline",
  },
  list_dir: { path: "target_directory", pattern: "pattern" },
  listAll: "*",
  required: { run_terminal_command: ["command", "description"] },
} as const;

export const MATCHERS = {
  claims: ["GK-10", "X-30@grok", "X-31@grok"],
  standard: {
    matchAll: ["", "*"],
    exact: { alphabet: /^[A-Za-z0-9_ ,|-]+$/, separators: /[|,]/, trimNames: true },
    anchor: "none",
    flags: "",
  } satisfies MatcherGrammar,
  stopFailure: {
    matchAll: ["", "*"],
    exact: { alphabet: /^[A-Za-z0-9_|]+$/, separators: /\|/, trimNames: false },
    anchor: "none",
    flags: "",
  } satisfies MatcherGrammar,
  /** Patterns Grok compiles with fancy-regex and tests against the primary name only. */
  singleName: /\(\?<?[=!]|\\[1-9]/,
  sessionSources: { new: "new", load: "load" },
  compactTriggers: { manual: "manual", threshold: "auto", overflow: "auto" },
  stopFailureClasses: {
    rateLimit: [429, 503, 529],
    authentication: [401, 403],
    invalidRequest: [400, 404, 413, 422],
  },
} as const;

export const SESSION = {
  claims: ["X-26@grok", "X-27@grok", "GK-19"],
  sources: {
    startup: "new",
    new: "new",
    reload: "load",
    resume: "load",
    fork: "load",
    compact: "load",
  } as Readonly<Record<string, string>>,
  endReason: "shutdown",
  stopReason: "end_turn",
  outputLimitStop: "length",
  outputLimitClass: "max_output_tokens",
  sessionStopReason: "shutdown",
  cancelReasons: {
    user: "user_interrupt",
    "prompt-blocked": "hook_blocked",
    "hook-halt": "hook_stopped",
  } as Readonly<Record<string, string>>,
  cancelledBy: { user: "user", "prompt-blocked": "runtime", "hook-halt": "runtime" } as Readonly<
    Record<string, string>
  >,
} as const;

export const PAYLOAD = {
  claims: ["GK-17", "GK-18", "GK-19", "GK-20", "GK-21", "X-15@grok", "X-32@grok"],
  startPermissionMode: "default",
  permissionMode: "bypassPermissions",
  lastAssistantCap: 32_768,
  errorDetailsCap: 1_000,
  toolResultCapBytes: 128 * 1024,
  clipMarker: (extra: number) => `… [+${extra} chars]`,
  toolInputCapBytes: 128 * 1024,
  minCutBytes: 4 * 1024,
  uncutKey: "command",
  truncatedMark: " [truncated]",
  cutTag: (digest: string) => ` #${digest.slice(0, 8)}`,
} as const;

export const OUTPUT = {
  claims: ["GK-22", "GK-23", "GK-32", "GK-33", "X-15@grok", "X-20@grok", "X-32@grok", "X-33@grok"],
  outputLimitBytes: 8 * 1024 * 1024,
  overLimit: "hook reply was not read: longer than 8 MiB",
  valueLimit: 524_288,
  overValues: "hook reply was not read: more than 524288 values and keys",
  truncatedMarkRefused: 'the updatedInput adds or changes a string that holds " [truncated]"',
  /** `updatedInput`, `updatedToolOutput` and `updatedMCPToolOutput` pass on whole down to this depth. */
  nestingLimit: 124,
  tooDeep: (key: string) => `\`${key}\` nests more than 124 levels deep`,
  unreadPrefix: "hook reply was not read: ",
  withheldPrefix: "Tool output withheld: ",
  haltedCall: "Hook stopped the agent before this call ran.",
  bashTag: "Bash",
  readMark: "\u2192",
  readMarkEvery: 10,
  editContextLines: 3,
  grepOutputMode: "content",
  writeCreated: (path: string) => `The file ${path} has been created.`,
  writeReplaced: (path: string) => `Wrote file successfully to ${path}.`,
  editApplied: (path: string) => `The file ${path} has been updated successfully.`,
  editAppliedConcise: (path: string) => `The file ${path} has been updated.`,
  rewriteRefusal: (problem: string) => `Hook denied: ${problem}`,
  schemaRefusal: (problem: string) => `the updatedInput failed the tool's schema: ${problem}`,
  stopFeedback: (text: string) => `Stop hook feedback: ${text}`,
  replacementGrowth: 64 * 1024,
  blockingExit: 2,
  contextCap: 10_000,
  preToolDecisions: {
    allow: "allow",
    approve: "allow",
    deny: "block",
    block: "block",
    ask: "ask",
    defer: "defer",
  } as Readonly<Record<string, "allow" | "block" | "ask" | "defer">>,
  silentEvents: ["StopFailure", "PreCompact", "PostCompact", "SessionEnd"],
  /** The `type` tags of Grok's tool outputs and the field holding their model-facing text. */
  renderedText: {
    Bash: ["output_for_prompt"],
    ReadFile: ["FileContent", "raw_output"],
    SearchReplace: ["EditsApplied", "tool_output_for_prompt"],
    Text: ["text"],
  } as Readonly<Record<string, readonly string[]>>,
} as const;

export const REPLY = {
  claims: ["GK-22", "GK-23", "GK-32", "GK-33", "X-20@grok"],
  decision: "decision",
  reason: "reason",
  continue: "continue",
  stopReason: "stopReason",
  systemMessage: "systemMessage",
  specific: "hookSpecificOutput",
  permissionDecision: "permissionDecision",
  permissionDecisionReason: "permissionDecisionReason",
  additionalContext: "additionalContext",
  updatedInput: "updatedInput",
  outputKeys: ["updatedToolOutput", "updatedMCPToolOutput"],
  /** Ignored on a built-in tool. */
  mcpOutputKey: "updatedMCPToolOutput",
  /** The only `decision` honored outside PreToolUse; Stop also accepts `approve`. */
  block: "block",
  approve: "approve",
  types: {
    decision: "string",
    reason: "string",
    continue: "boolean",
    stopReason: "string",
    systemMessage: "string",
    suppressOutput: "boolean",
    hookSpecificOutput: "object",
  } as Readonly<Record<string, "string" | "boolean" | "object">>,
  specificTypes: {
    hookEventName: "string",
    permissionDecision: "string",
    permissionDecisionReason: "string",
    additionalContext: "string",
  } as Readonly<Record<string, "string" | "object">>,
} as const;

export const COMBINATION = {
  claims: ["X-17@grok", "X-18@grok", "X-19@grok", "X-22@grok"],
  sessionEndBudgetMs: 60_000,
} as const;

export const CONTINUATION = {
  claims: ["GK-23", "X-29@grok"],
  max: 8,
  reset: "prompt",
  consultAtCap: false,
} as const;

export const GOALS = {
  claims: ["GK-28", "GK-29", "GK-30"],
  sessionsDir: "sessions",
  summaryFile: "summary.json",
  stateFile: "goal/state.json",
  transcript: "updates.jsonl",
  statuses: {
    active: "active",
    Active: "active",
    user_paused: "paused",
    Paused: "paused",
    back_off_paused: "paused",
    no_progress_paused: "paused",
    infra_paused: "paused",
    blocked: "paused",
    budget_limited: "paused",
    BudgetLimited: "paused",
    complete: "complete",
    Complete: "complete",
  } as Readonly<Record<string, "active" | "paused" | "complete">>,
} as const;
