import type {
  ExtensionAPI,
  ExtensionContext,
  SessionBeforeCompactEvent,
  SessionShutdownEvent,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";

export type HarnessId = "claude" | "codex" | "grok" | "antigravity";

export type Scope = "managed" | "user" | "project";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface Frontmatter {
  /** Absent when the text has no leading `---` fence. */
  data: ParseResult<Record<string, unknown>> | undefined;
  /** Text after the closing fence, or the whole text when there is no fence. */
  body: string;
}

/** Real parsers supplied by the engine, so harness modules carry no parser dependencies. */
export interface Parsers {
  toml(text: string): ParseResult<Record<string, unknown>>;
  yaml(text: string): ParseResult<unknown>;
  frontmatter(text: string): Frontmatter;
}

export interface DiscoveryContext {
  /** Pi's session working directory, as Pi reports it. */
  cwd: string;
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  parse: Parsers;
}

export type DiagnosticKind = "disabled" | "untrusted" | "unsupported" | "invalid" | "skipped";

export interface Diagnostic {
  harness: HarnessId;
  kind: DiagnosticKind;
  path: string | undefined;
  subject: string | undefined;
  message: string;
}

export interface Discovery<T> {
  items: readonly T[];
  diagnostics: readonly Diagnostic[];
}

export interface HomeResolution {
  path: string;
  source: "env" | "default";
  variable: string | undefined;
  /** False when the harness itself would refuse this home (for example a CODEX_HOME that is not a directory). */
  usable: boolean;
  problem: string | undefined;
}

export type RuleTrigger =
  | { kind: "always" }
  | { kind: "model_decision" }
  | { kind: "glob"; globs: readonly string[]; matches(absolutePath: string): boolean }
  | { kind: "manual" };

export interface RuleSource {
  harness: HarnessId;
  path: string;
  scope: Scope;
  kind: "context" | "rule";
  name: string;
  /** Display text; rosetta metadata where the harness defines none. */
  description: string | undefined;
  trigger: RuleTrigger;
  /** The text the harness itself would inject: imports expanded, comments and frontmatter handled as it does. */
  body: string;
}

export interface ScanPolicy {
  /** Deepest level, counting the root's children as 1, whose SKILL.md is a skill. */
  maxDepth: number;
  descendPastSkill: boolean;
  skipHidden: boolean;
  skipNames: readonly string[];
  followSymlinks: boolean;
  /** `<package>/<semver>/SKILL.md` loads one version per package: the highest stable, else the highest prerelease. */
  versionedPackages: boolean;
}

/** Roots are returned in the harness's own precedence order; the first root wins a name clash. */
export interface SkillRoot {
  harness: HarnessId;
  path: string;
  scope: Scope;
  scan: ScanPolicy;
}

export interface CommandContext {
  sessionId: string;
  cwd: string;
  launchCwd: string;
}

export interface CommandFile {
  harness: HarnessId;
  path: string;
  scope: Scope;
  /** The name the harness gives the command, without the leading slash. */
  name: string;
  description: string | undefined;
  /**
   * Required when the harness's argument syntax differs from Pi's or `name` differs from the file's
   * base name; the engine then expands typed `/name args` to the rendered text before Pi's own expansion.
   * Absent means Pi loads the file as a prompt template unchanged.
   */
  render?: (args: string, context: CommandContext) => string;
}

export interface McpServerEntry {
  name: string;
  enabled: boolean;
}

export interface McpListing {
  harness: HarnessId;
  label: string;
  path: string;
  scope: Scope;
  servers: readonly McpServerEntry[];
}

export type ImportedGoalStatus = "active" | "paused" | "complete" | "cancelled" | "unknown";

export interface GoalScope {
  sessionCwd: string;
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
  inScope(path: string | undefined): boolean;
}

export interface GoalCandidate {
  harness: HarnessId;
  objective: string;
  providerStatus: string;
  status: ImportedGoalStatus;
  usedSeconds: number | undefined;
  timeIsEstimate: boolean;
  /** The objective or status was inferred from files the harness does not define as goal state. */
  heuristic: boolean;
  cwd: string | undefined;
  updatedMs: number;
  threadId: string | undefined;
  goalId: string | undefined;
  transcriptPath: string | undefined;
}

export interface GoalImporter {
  find(scope: GoalScope): Promise<readonly GoalCandidate[]>;
}

/** Points in a Pi session at which harness hook events can fire. */
export type Moment =
  | "session_start"
  | "prompt"
  | "turn_start"
  | "turn_end"
  | "tool_call"
  | "tool_result"
  | "settle"
  | "interrupt"
  | "compact_before"
  | "compact_after"
  | "session_end";

/** What the engine does with the combined outcome of the handlers bound at a moment. */
export type BindingRole =
  | "session-context"
  | "prompt-gate"
  | "turn-gate"
  | "tool-gate"
  | "tool-result"
  | "stop-gate"
  | "compact-gate"
  | "observe";

export interface EventBinding {
  nativeEvent: string;
  moment: Moment;
  role: BindingRole;
  /** Narrows when the native event fires at the moment, for example only for failed tool results. */
  when?: (data: EventData) => boolean;
}

export interface SessionInfo {
  id: string;
  file: string | undefined;
  cwd: string;
  /** Real path of the working directory when the session started. */
  launchCwd: string;
  startReason: SessionStartEvent["reason"];
  mode: ExtensionContext["mode"];
  hasUI: boolean;
}

export interface PromptInfo {
  /** A fresh id for each user input. */
  id: string;
  index: number;
  text: string;
  streaming: "steer" | "followUp" | undefined;
}

export interface TurnInfo {
  index: number;
  id: string;
}

export interface PiToolCall {
  name: string;
  callId: string;
  parentCallId: string | undefined;
  /** Pi's validated arguments; views must not mutate it. */
  input: Readonly<Record<string, unknown>>;
  mcp: { server: string; tool: string } | undefined;
  /** Pi's `write` only: whether the file at `input.path` existed when Pi announced the call. */
  pathExisted: boolean | undefined;
}

export interface PiToolResult {
  text: string;
  isError: boolean;
  details: unknown;
  durationMs: number | undefined;
}

export interface EventData {
  moment: Moment;
  session: SessionInfo;
  model: string | undefined;
  /** The model's context window in tokens. */
  contextWindow: number | undefined;
  prompt: PromptInfo | undefined;
  turn: TurnInfo | undefined;
  tool?: { call: PiToolCall; result?: PiToolResult };
  settle?: {
    outcome: "completed" | "error";
    lastAssistantText: string;
    error: { message: string; status: number | undefined } | undefined;
  };
  /** This harness's own Stop continuation state. */
  stop?: { active: boolean; count: number };
  interrupt?: { cause: "user" | "prompt-blocked" | "hook-halt" | "shutdown" };
  compaction?: {
    reason: SessionBeforeCompactEvent["reason"];
    customInstructions: string | undefined;
    summary: string | undefined;
    willRetry: boolean;
  };
  sessionEnd?: { reason: SessionShutdownEvent["reason"] };
  turnEnd?: { outcome: "completed" | "aborted" | "error"; lastAssistantText: string };
}

export type MapBack = { ok: true; input: Record<string, unknown> } | { ok: false; reason: string };

export interface ToolView {
  name: string;
  input: Readonly<Record<string, unknown>>;
  /** Names a matcher or condition is tested against, `name` first. */
  matchNames: readonly string[];
  /** Index of the Pi edit this view covers when one Pi call becomes several harness calls. */
  part: number | undefined;
  /**
   * Turns a hook's replacement input into the complete Pi input, given the current Pi input.
   * The engine validates the result against the Pi tool's schema before applying it.
   */
  mapBack(updated: unknown, current: Readonly<Record<string, unknown>>): MapBack;
}

export interface ToolViewContext {
  cwd: string;
  homeDir: string;
  platform: NodeJS.Platform;
  /** Resolves a path argument the way Pi's built-in tools do. */
  resolvePath(raw: string): string;
}

export interface HookHandler {
  harness: HarnessId;
  /** Unique within one discovery; the harness's own handler name where it has one. */
  name: string;
  source: string;
  scope: Scope;
  nativeEvent: string;
  matcher: string | undefined;
  type: string;
  command: string;
  /** What runs (resolved command and arguments), used for cross-harness deduplication. */
  identity: string;
  /** Undefined when the harness enforces no timeout on this handler. */
  timeoutMs: number | undefined;
  execution: "sync" | "async";
  /** A failed run counts as a block, where the harness honors that for this event. */
  failClosed: boolean;
  /** The harness withholds this handler until the folder is trusted. */
  folderTrust: "required" | "not-required";
  /** Higher wins when the combination policy selects a rewrite by precedence. */
  precedence: number;
  /**
   * Why rosetta cannot run this handler, for a handler type the harness runs and rosetta does not. The
   * engine never spawns it and counts every selected run as a failure with this reason, so only
   * `failClosed` changes the outcome. A harness returns such a handler only when it fails closed.
   */
  unsupported: string | undefined;
}

/**
 * Discovery reports project hooks whatever the folder trust; the engine withholds project-scope and
 * folder-trust handlers until rosetta's trust decision allows them.
 */
export interface HookDiscoveryContext extends DiscoveryContext {
  interactive: boolean;
}

/** Handlers are returned in the harness's run order and are never copied by the engine. */
export interface HookDiscovery {
  handlers: readonly HookHandler[];
  diagnostics: readonly Diagnostic[];
}

export type SpawnPlan =
  | { kind: "exec"; file: string; args: readonly string[] }
  | { kind: "shell"; shell: string; shellArgs: readonly string[]; command: string };

/** Applied over the Pi process environment. */
export interface EnvPlan {
  set: Readonly<Record<string, string>>;
  unset: readonly string[];
}

export interface ExecResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  timedOut: boolean;
  spawnError: string | undefined;
  durationMs: number;
}

/**
 * A harness-neutral reading of one hook run. The harness sets only what its own runtime would honor
 * for this event, so the engine applies every field it receives.
 */
export interface HookOutcome {
  failure?: string;
  block?: string;
  ask?: string;
  halt?: { reason: string; timing: "now" | "after-tool" };
  continueWith?: string;
  context: readonly string[];
  messages: readonly string[];
  updatedInput?: unknown;
  replaceOutput?: string;
}

export interface CombinationPolicy {
  execution: "parallel" | "sequential";
  /** Sequential only: outcomes that end the chain before later handlers run. */
  stopOn: readonly ("block" | "halt")[];
  blockReason: "first" | "all";
  rewrite: "last-completed" | "last-in-order" | "highest-precedence";
  /** Sequential only: later handlers see the input as rewritten by earlier ones. */
  chainInput: boolean;
  /** Sequential only: later handlers see the tool output as replaced by earlier ones. */
  chainOutput: boolean;
  blockDropsContext: boolean;
  /** Deadline for the whole group, when the harness shares one budget across its handlers. */
  budgetMs: number | undefined;
}

/** The handlers bound at one binding, and the environment, for policies that depend on them. */
export interface PolicyContext {
  handlers: readonly HookHandler[];
  env: Readonly<Record<string, string | undefined>>;
}

export interface ContinuationCap {
  /** Undefined when the harness sets no cap. */
  max: number | undefined;
  reset: "tool-call" | "prompt";
}

export interface HookProtocol {
  rediscover: "session" | "prompt";
  discover(ctx: HookDiscoveryContext): HookDiscovery;
  bindings: readonly EventBinding[];
  toolViews(call: PiToolCall, ctx: ToolViewContext): readonly ToolView[];
  selects(
    handler: HookHandler,
    binding: EventBinding,
    data: EventData,
    view: ToolView | undefined,
  ): boolean;
  /** Undefined when the harness runs every copy of an identical handler. */
  dedupeKey(handler: HookHandler, view: ToolView | undefined): string | undefined;
  policy(binding: EventBinding, context: PolicyContext): CombinationPolicy;
  payload(
    handler: HookHandler,
    binding: EventBinding,
    data: EventData,
    view: ToolView | undefined,
  ): Record<string, unknown>;
  stdin(payload: Record<string, unknown>): string;
  cwd(handler: HookHandler, data: EventData): string;
  env(handler: HookHandler, data: EventData): EnvPlan;
  spawn(
    handler: HookHandler,
    data: EventData,
    env: Readonly<Record<string, string | undefined>>,
  ): SpawnPlan;
  outputLimitBytes: number;
  asyncConcurrency: number | undefined;
  parse(
    handler: HookHandler,
    binding: EventBinding,
    data: EventData,
    view: ToolView | undefined,
    result: ExecResult,
  ): HookOutcome;
  continuation(env: Readonly<Record<string, string | undefined>>): ContinuationCap;
  sessionSource(reason: SessionStartEvent["reason"] | "compact"): string;
  endReason(reason: SessionShutdownEvent["reason"]): string;
}

/** The upstream release a harness module emulates; it matches the evidence ledger's artifacts. */
export interface HarnessTarget {
  product: string;
  version: string;
  /** Date the vendor documentation was read, when docs are part of the evidence. */
  docsRetrieved?: string;
  /** Which of the upstream's execution routes is emulated, when it has more than one. */
  route?: string;
}

/** A Pi tool call that completed without error, as the engine reports it for on-demand instructions. */
export interface FileAccess {
  /** The Pi tool's name. */
  toolName: string;
  input: Readonly<Record<string, unknown>>;
  /** The text the tool returned. */
  output: string;
  /** Resolves a path argument the way Pi's built-in tools do. */
  resolvePath(raw: string): string;
  /** The session model's context window in tokens, when Pi reports one. */
  contextWindow: number | undefined;
}

export interface Harness {
  id: HarnessId;
  label: string;
  target: HarnessTarget;
  home(ctx: DiscoveryContext): HomeResolution;
  rules(ctx: DiscoveryContext): Discovery<RuleSource>;
  /**
   * Instructions the harness loads when a tool call reads, writes or edits a file, beyond the glob
   * rules it returned from `rules`. The engine attaches each path once per session.
   */
  rulesOnAccess(ctx: DiscoveryContext, access: FileAccess): Discovery<RuleSource>;
  skills(ctx: DiscoveryContext): Discovery<SkillRoot>;
  commands(ctx: DiscoveryContext): Discovery<CommandFile>;
  mcp(ctx: DiscoveryContext): Discovery<McpListing>;
  hooks: HookProtocol;
  goals: GoalImporter;
}

export type RegisterRosetta = (pi: ExtensionAPI, harnesses: readonly Harness[]) => void;
