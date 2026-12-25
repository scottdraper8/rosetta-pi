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

export interface Parsers {
  toml(text: string): ParseResult<Record<string, unknown>>;
  yaml(text: string): ParseResult<unknown>;
  frontmatter(text: string): Frontmatter;
}

export interface DiscoveryContext {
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
  followSymlinks: boolean;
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
  name: string;
  description: string | undefined;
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
  contextWindow: number | undefined;
  prompt: PromptInfo | undefined;
  turn: TurnInfo | undefined;
  tool?: { call: PiToolCall; result?: PiToolResult };
  settle?: {
    outcome: "completed" | "error";
    lastAssistantText: string;
    error: { message: string; status: number | undefined } | undefined;
  };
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
  matchNames: readonly string[];
  part: number | undefined;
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
}

export interface PolicyContext {
  handlers: readonly HookHandler[];
  env: Readonly<Record<string, string | undefined>>;
}

export interface ContinuationCap {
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
}

export interface Harness {
  id: HarnessId;
  label: string;
  target: HarnessTarget;
  home(ctx: DiscoveryContext): HomeResolution;
  rules(ctx: DiscoveryContext): Discovery<RuleSource>;
  rulesOnAccess(ctx: DiscoveryContext, access: FileAccess): Discovery<RuleSource>;
  skills(ctx: DiscoveryContext): Discovery<SkillRoot>;
  commands(ctx: DiscoveryContext): Discovery<CommandFile>;
  mcp(ctx: DiscoveryContext): Discovery<McpListing>;
  hooks: HookProtocol;
  goals: GoalImporter;
}

export type RegisterRosetta = (pi: ExtensionAPI, harnesses: readonly Harness[]) => void;
