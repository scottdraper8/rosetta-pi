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
  data: ParseResult<Record<string, unknown>> | undefined;
  body: string;
}

export interface FrontmatterOptions {
  /** "text" reads every scalar as its source text, as a YAML failsafe schema does. */
  scalars?: "typed" | "text";
}

export interface Parsers {
  toml(text: string): ParseResult<Record<string, unknown>>;
  yaml(text: string): ParseResult<unknown>;
  frontmatter(text: string, options?: FrontmatterOptions): Frontmatter;
}

export interface DiscoveryContext {
  cwd: string;
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  parse: Parsers;
  /** Stands for the filesystem root when reading machine-wide files such as managed settings; unset in Pi. */
  systemRoot?: string;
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
  description: string | undefined;
  trigger: RuleTrigger;
  body: string;
}

export interface ScanPolicy {
  /** Deepest level, counting the root's children as 1, whose SKILL.md is a skill. */
  maxDepth: number;
  descendPastSkill: boolean;
  skipHidden: boolean;
  skipNames: readonly string[];
  /** Folders under which no skill is taken. */
  skipPaths?: readonly string[];
  followSymlinks: boolean;
  versionedPackages: boolean;
}

/** Roots are returned in the harness's own precedence order; the first root wins a name clash. */
export interface SkillRoot {
  harness: HarnessId;
  path: string;
  scope: Scope;
  scan: ScanPolicy;
  /** The harness's vendor ships these skills with the harness; rosetta leaves them out unless the user turns them on. */
  bundled?: true;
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
  name: string;
  description: string | undefined;
  render?: (args: string, context: CommandContext) => string | Promise<string>;
}

/** A skill that loads once work reaches a folder below the working directory. */
export interface SkillFile {
  harness: HarnessId;
  path: string;
  scope: Scope;
  name: string;
  /** The name to use when `name` is already taken, such as `apps/web:deploy`. */
  qualifiedName: string;
  /** The folder, relative to the working directory, whose files the skill applies to. */
  directory?: string;
  description: string;
  modelInvocable: boolean;
  render: NonNullable<CommandFile["render"]>;
}

export type AgentThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentModelFamily {
  /** The harness's name for the family, such as `sonnet`. */
  name: string;
  /** Matches a canonical model id of the family; its first group is the version. */
  pattern: RegExp;
}

export interface AgentModel {
  /** The Pi providers that serve the harness's own models, preferred first. */
  providers: readonly string[];
  /** Model ids to try in order, as the harness names them. */
  ids: readonly string[];
  /** A family to fall back on when no id is known. */
  family?: AgentModelFamily;
  /** Whether a parent session running a model of the family runs the agent on that model. */
  followParent?: boolean;
  /** The value as the harness file wrote it, for reports. */
  written: string;
}

export interface AgentFile {
  harness: HarnessId;
  path: string;
  scope: Scope;
  name: string;
  description: string;
  systemPrompt: string;
  /** Pi tool names; undefined keeps the subagent's usual tools. */
  tools?: readonly string[];
  /** Undefined inherits the parent's model. */
  model?: AgentModel;
  thinkingLevel?: AgentThinkingLevel;
  /** Settings the harness file sets that a Pi subagent cannot apply, each a short phrase. */
  unsupported: readonly string[];
}

export type ImportedGoalStatus = "active" | "paused" | "complete" | "cancelled" | "unknown";

export interface GoalScope {
  sessionCwd: string;
  homeDir: string;
  env: Readonly<Record<string, string | undefined>>;
  parse: Parsers;
  inScope(path: string | undefined): boolean;
}

export interface GoalCandidate {
  harness: HarnessId;
  objective: string;
  providerStatus: string;
  status: ImportedGoalStatus;
  usedSeconds: number | undefined;
  timeIsEstimate: boolean;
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

export type Moment =
  | "session_start"
  | "prompt"
  | "turn_start"
  | "turn_end"
  | "response_end"
  | "tool_call"
  | "tool_result"
  | "settle"
  | "interrupt"
  | "compact_before"
  | "compact_after"
  | "session_end";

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
  when?: (data: EventData) => boolean;
}

export interface SessionInfo {
  id: string;
  file: string | undefined;
  cwd: string;
  launchCwd: string;
  startReason: SessionStartEvent["reason"];
  mode: ExtensionContext["mode"];
  hasUI: boolean;
}

export interface PromptInfo {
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
  pathExisted: boolean | undefined;
  /** The file's text before a write or edit call, read when the call started; null when it did not exist. */
  originalContent?: string | null;
}

export interface PiToolResult {
  text: string;
  isError: boolean;
  details: unknown;
  durationMs: number | undefined;
  /** Set when Pi's run was already aborted as the result arrived: "hook-halt" when a hook's stop made rosetta abort it. */
  abortedBy?: "user" | "hook-halt";
}

/** What the latest model response reasoned at, as far as Pi reports it. */
export interface ReasoningInfo {
  /** Pi's thinking level for the latest response, else the session's. */
  level: string | undefined;
  /** The provider-native level the latest response reports. */
  providerLevel: string | undefined;
  /** The effort Pi's Anthropic Messages adapter sends for `level`, on a model with adaptive thinking. */
  anthropicEffort: string | undefined;
}

/** Pi's token counts for one response: input excludes cache reads and writes; reasoning is part of output. */
export interface TurnUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number | undefined;
  totalTokens: number;
}

export interface EventData {
  moment: Moment;
  session: SessionInfo;
  model: string | undefined;
  contextWindow: number | undefined;
  reasoning?: ReasoningInfo;
  prompt: PromptInfo | undefined;
  turn: TurnInfo | undefined;
  tool?: { call: PiToolCall; result?: PiToolResult };
  settle?: {
    outcome: "completed" | "error";
    /** The run's final assistant message's stop reason, such as "stop", "length" or "error". */
    stopReason?: string | undefined;
    lastAssistantText: string;
    error:
      | {
          message: string;
          status: number | undefined;
          /** The `error.type` of a JSON error body in the message, such as Anthropic's "rate_limit_error". */
          type?: string;
          /** "request" when the model request failed, "agent" when Pi's agent loop threw outside any request. */
          source?: "request" | "agent";
        }
      | undefined;
  };
  stop?: { active: boolean; count: number };
  interrupt?: {
    cause: "user" | "prompt-blocked" | "hook-halt" | "shutdown";
    /** The handler that blocked the prompt or stopped the agent, and its reason. */
    by?: { handler: HookHandler; reason: string } | undefined;
  };
  compaction?: {
    reason: SessionBeforeCompactEvent["reason"];
    customInstructions: string | undefined;
    summary: string | undefined;
    willRetry: boolean;
  };
  sessionEnd?: { reason: SessionShutdownEvent["reason"] };
  turnEnd?: {
    outcome: "completed" | "aborted" | "error";
    lastAssistantText: string;
    /** The assistant message's usage, response id and error message, as Pi reports them. */
    usage?: TurnUsage | undefined;
    responseId?: string | undefined;
    errorMessage?: string | undefined;
  };
}

export type MapBack = { ok: true; input: Record<string, unknown> } | { ok: false; reason: string };

export interface ToolView {
  name: string;
  input: Readonly<Record<string, unknown>>;
  matchNames: readonly string[];
  part: number | undefined;
  /** The absolute path a file tool opens, or the folder a search reads. */
  resolvedPath?: string;
  mapBack(updated: unknown, current: Readonly<Record<string, unknown>>): MapBack;
}

export interface ToolViewContext {
  cwd: string;
  homeDir: string;
  platform: NodeJS.Platform;
  resolvePath(raw: string): string;
}

export interface HookHandler {
  harness: HarnessId;
  name: string;
  source: string;
  scope: Scope;
  nativeEvent: string;
  matcher: string | undefined;
  type: string;
  command: string;
  identity: string;
  timeoutMs: number | undefined;
  execution: "sync" | "async";
  failClosed: boolean;
  folderTrust: "required" | "not-required";
  precedence: number;
  /**
   * Why rosetta cannot run this handler, for a handler type the harness runs and rosetta does not. The
   * engine never spawns it and counts every selected run as a failure with this reason, so only
   * `failClosed` changes the outcome. A harness returns such a handler only when it fails closed.
   */
  unsupported: string | undefined;
  /** Shown as Pi's working message while this synchronous handler runs. */
  statusMessage?: string;
}

/**
 * Discovery reports project hooks whatever the folder trust; the engine withholds project-scope and
 * folder-trust handlers until rosetta's trust decision allows them.
 */
export interface HookDiscoveryContext extends DiscoveryContext {
  interactive: boolean;
}

export interface HookDiscovery {
  handlers: readonly HookHandler[];
  diagnostics: readonly Diagnostic[];
}

export type SpawnPlan =
  | { kind: "exec"; file: string; args: readonly string[] }
  | { kind: "shell"; shell: string; shellArgs: readonly string[]; command: string };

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
  stdoutOverflowBlank?: boolean;
  timedOut: boolean;
  spawnError: string | undefined;
  durationMs: number;
}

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
  prepend?: readonly string[];
}

export interface CombinationPolicy {
  execution: "parallel" | "sequential";
  stopOn: readonly ("block" | "halt")[];
  blockReason: "first" | "all";
  rewrite: "last-completed" | "last-in-order" | "highest-precedence";
  chainInput: boolean;
  chainOutput: boolean;
  blockDropsContext: boolean;
  budgetMs: number | undefined;
  recheck?: (rewriter: HookHandler, handler: HookHandler) => boolean;
}

export interface PolicyContext {
  handlers: readonly HookHandler[];
  env: Readonly<Record<string, string | undefined>>;
}

export interface ContinuationCap {
  max: number | undefined;
  reset: "tool-call" | "prompt";
  /** Whether stop hooks still run once the cap is reached; their replies are then ignored. */
  consultAtCap: boolean;
}

export interface HookProtocol {
  rediscover: "session" | "prompt";
  discover(ctx: HookDiscoveryContext): HookDiscovery;
  /** Changes when a file `discover` reads changes; the engine then rediscovers before its next dispatch. */
  configStamp?(ctx: DiscoveryContext): string;
  bindings: readonly EventBinding[];
  toolViews(call: PiToolCall, ctx: ToolViewContext): readonly ToolView[];
  selects(
    handler: HookHandler,
    binding: EventBinding,
    data: EventData,
    view: ToolView | undefined,
  ): boolean;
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
  /** What the model reads as the result of a call a hook stopped the agent at; the stop reason when absent. */
  haltedCallText?: string;
  /** The message that carries a stop hook's feedback to the model, given a block reason or added context. */
  stopFeedback?(text: string, kind: "block" | "context"): string;
  /** Set when the harness words a tool hook's block reasons and added context itself, so rosetta adds no label. */
  wordsToolNotes?: boolean;
  /**
   * With "message", tool hooks' additional context reaches the model unlabelled in its own message after
   * the tool result; otherwise as a note on the result.
   */
  toolContext?: "message";
  /** How a refused rewrite reads to the model, given why the rewritten input was refused. */
  rewriteRefusal?(problem: string): string;
  sessionSource(reason: SessionStartEvent["reason"] | "compact"): string;
  endReason(reason: SessionShutdownEvent["reason"]): string;
}

export interface HarnessTarget {
  product: string;
  version: string;
  docsRetrieved?: string;
  route?: string;
}

export interface FileAccess {
  toolName: string;
  input: Readonly<Record<string, unknown>>;
  output: string;
  resolvePath(raw: string): string;
  contextWindow: number | undefined;
  model: string | undefined;
}

/** A folder below the working directory and what the harness loads once a file in it is used. */
export interface OnAccessFolder {
  folder: string;
  rules: RuleSource[];
  skills: SkillFile[];
}

export interface Harness {
  id: HarnessId;
  label: string;
  target: HarnessTarget;
  home(ctx: DiscoveryContext): HomeResolution;
  rules(ctx: DiscoveryContext): Discovery<RuleSource>;
  rulesOnAccess(ctx: DiscoveryContext, access: FileAccess): Discovery<RuleSource>;
  skills(ctx: DiscoveryContext): Discovery<SkillRoot>;
  skillsOnAccess?(ctx: DiscoveryContext, access: FileAccess): Discovery<SkillFile>;
  /** What rulesOnAccess and skillsOnAccess would load from each of these folders, for listing. */
  inventoryOnAccess?(ctx: DiscoveryContext, dirs: readonly string[]): OnAccessFolder[];
  commands(ctx: DiscoveryContext): Discovery<CommandFile>;
  agents(ctx: DiscoveryContext): Discovery<AgentFile>;
  hooks: HookProtocol;
  goals: GoalImporter;
  /** Asks what the harness's own startup dialogs would ask before rules load; answers last for the process. */
  consent?(ctx: DiscoveryContext, prompt: ConsentPrompt): Promise<void>;
}

export interface ConsentPrompt {
  hasUI: boolean;
  confirm(title: string, message: string): Promise<boolean>;
}

export type RegisterRosetta = (pi: ExtensionAPI, harnesses: readonly Harness[]) => void;
