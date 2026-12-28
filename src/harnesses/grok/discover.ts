import { readdirSync, readFileSync, statSync } from "node:fs";
import {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
  parse,
  relative,
} from "node:path";
import {
  asRecord,
  errorMessage,
  isDirectory,
  isFile,
  readJson,
  realOrResolved,
} from "../../shared.js";
import { matcherForm } from "../common/matcher.js";
import type {
  Diagnostic,
  HookDiscovery,
  HookDiscoveryContext,
  HookHandler,
  Scope,
} from "../types.js";
import { homePath, readToml, type TomlFile, workspace } from "./paths.js";
import {
  DECLINED_HOOKS,
  ENV,
  EVENT_ALIASES,
  EVENTS,
  FOLDER_TRUST,
  type GrokEvent,
  HANDLER,
  MANAGED_ONLY,
  MATCHERS,
  SOURCES,
  TIMEOUTS,
  WINDOWS,
  WORKSPACE,
} from "./profile.js";

export interface GrokHandler {
  event: GrokEvent;
  args: readonly string[] | undefined;
  env: Readonly<Record<string, string>>;
  file: string | undefined;
  command: string;
  root: string;
  runName: string;
  key: string;
  managedPolicy: boolean;
  via?: readonly string[] | undefined;
  refused?: string | undefined;
}

export const handlerData = new WeakMap<HookHandler, GrokHandler>();

const EVENT_NAMES = Object.keys(EVENTS).filter((key) => key !== "claims") as GrokEvent[];

export function eventOf(key: string): GrokEvent | undefined {
  for (const event of EVENT_NAMES) {
    const camel = `${event[0]?.toLowerCase()}${event.slice(1)}`;
    if (key === event || key === EVENTS[event].snake || key === camel) return event;
  }
  return EVENT_ALIASES.names[key];
}

interface Source {
  label: string;
  path: string;
  dir: string;
  scope: Scope;
  tier: number;
  enforced: boolean;
  beforeTrust: boolean;
}

interface Loaded {
  handler: HookHandler;
  own: GrokHandler;
  source: Source;
  tier: number;
  order: number;
}

type Env = HookDiscoveryContext["env"];

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "grok", kind, path, subject, message };
}

function asksFor(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  const record = asRecord(value);
  return record ? Object.keys(record).length > 0 : true;
}

const RUNNER = new Set<string>(ENV.reserved);
const REFERENCE = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;

export function substitute(text: string, lookup: (name: string) => string | undefined): string {
  return text.replace(REFERENCE, (whole, braced: string | undefined, bare: string | undefined) => {
    const value = lookup((braced ?? bare) as string);
    return value === undefined ? whole : value;
  });
}

function singlePath(command: string): string | undefined {
  const text = command.trim();
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
  const single = /^'([^']+)'$/.exec(text);
  if (single) return single[1];
  const double = /^"([^"$`\\]+)"$/.exec(text);
  return double ? double[1] : undefined;
}

function isExecutable(path: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && (platform === "win32" || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

const PROJECT_DIR_PATH = new RegExp(
  `^(?:\\$\\{${ENV.projectDir}\\}|\\$${ENV.projectDir})[/\\\\](.+)$`,
);

function pathExtensions(env: Env, platform: NodeJS.Platform): string[] {
  if (platform !== "win32") return [""];
  const listed = (env[WINDOWS.pathExtEnv] ?? "").split(WINDOWS.pathListSeparator).filter(Boolean);
  return ["", ...listed];
}

function searchPath(name: string, env: Env, platform: NodeJS.Platform): string | undefined {
  const separator = platform === "win32" ? WINDOWS.pathListSeparator : delimiter;
  for (const entry of (env.PATH ?? "").split(separator)) {
    if (!entry || !isAbsolute(entry)) continue;
    for (const ext of pathExtensions(env, platform)) {
      const candidate = join(entry, `${name}${ext}`);
      if (isExecutable(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

function resolveProgram(
  path: string,
  dir: string,
  root: string,
  env: Env,
  platform: NodeJS.Platform,
): string {
  const projectDir = PROJECT_DIR_PATH.exec(path);
  if (projectDir?.[1] && !isAbsolute(projectDir[1])) return join(root, projectDir[1]);
  if (isAbsolute(path)) return path;
  if (/[/\\]/.test(path)) return join(dir, path);
  for (const ext of pathExtensions(env, platform)) {
    const beside = join(dir, `${path}${ext}`);
    if (isFile(beside)) return beside;
  }
  return searchPath(path, env, platform) ?? path;
}

function windowsLaunch(
  file: string,
  env: Env,
  platform: NodeJS.Platform,
): { via: readonly string[] | undefined; refused: string | undefined } {
  if (platform !== "win32") return { via: undefined, refused: undefined };
  const ext = extname(file).toLowerCase();
  if (ext === WINDOWS.script) {
    const shell = searchPath(WINDOWS.pwsh, env, platform) ?? WINDOWS.windowsPowerShell;
    return { via: [shell, ...WINDOWS.scriptArgs], refused: undefined };
  }
  if ((WINDOWS.batch as readonly string[]).includes(ext))
    return {
      via: [env[WINDOWS.comSpecEnv] || WINDOWS.cmd, ...WINDOWS.cmdArgs],
      refused: undefined,
    };
  if ((WINDOWS.direct as readonly string[]).includes(ext))
    return { via: undefined, refused: undefined };
  if (env[WINDOWS.shellEnv]?.trim().toLowerCase() === WINDOWS.gitBash)
    return { via: undefined, refused: undefined };
  return { via: undefined, refused: WINDOWS.cannotStart(file) };
}

function timeoutMs(event: GrokEvent, seconds: number | undefined, env: Env): number {
  if (event === "SessionEnd") {
    if (seconds !== undefined && seconds > 0)
      return Math.min(Math.round(seconds * 1000), TIMEOUTS.sessionEndMaxMs);
    const raw = env[TIMEOUTS.sessionEndEnv]?.trim();
    const value = raw && /^\d+$/.test(raw) ? Number(raw) : undefined;
    return value !== undefined && value > 0
      ? Math.min(value, TIMEOUTS.sessionEndMaxMs)
      : EVENTS.SessionEnd.timeoutMs;
  }
  return seconds !== undefined && seconds > 0
    ? Math.round(seconds * 1000)
    : EVENTS[event].timeoutMs;
}

function precedence(event: GrokEvent, tier: number): number {
  const shared = event === "PostToolUse" || event === "PostToolUseFailure";
  return shared && tier < SOURCES.adminTierFloor ? SOURCES.hookFileTier : tier;
}

class Collector {
  readonly loaded: Loaded[] = [];
  readonly diagnostics: Diagnostic[] = [];
  readonly seenFiles = new Set<string>();

  readonly ctx: HookDiscoveryContext;
  readonly root: string;

  constructor(ctx: HookDiscoveryContext, root: string) {
    this.ctx = ctx;
    this.root = root;
  }

  note(
    kind: Diagnostic["kind"],
    path: string | undefined,
    subject: string | undefined,
    message: string,
  ): false {
    this.diagnostics.push(diagnostic(kind, path, subject, message));
    return false;
  }

  readHooks(source: Source, hooks: unknown): void {
    if (hooks === undefined) return;
    const table = asRecord(hooks);
    if (!table) {
      this.note("invalid", source.path, "hooks", "hooks is not an object");
      return;
    }
    const byEvent = new Map<GrokEvent, Array<{ key: string; groups: unknown }>>();
    for (const [key, groups] of Object.entries(table)) {
      const event = eventOf(key);
      if (!event) {
        this.note("skipped", source.path, key, `${key} is not a Grok hook event`);
        continue;
      }
      if (EVENTS[event].moment === undefined) {
        this.note("unsupported", source.path, key, `${event} has no Pi counterpart`);
        continue;
      }
      byEvent.set(event, [...(byEvent.get(event) ?? []), { key, groups }]);
    }
    for (const event of EVENT_NAMES) {
      let index = 0;
      for (const { key, groups } of byEvent.get(event) ?? []) {
        if (!Array.isArray(groups)) {
          this.note("invalid", source.path, key, `${key} is not a list of matcher groups`);
          continue;
        }
        for (const group of groups) this.readGroup(source, event, index++, group);
      }
    }
  }

  readGroup(source: Source, event: GrokEvent, index: number, raw: unknown): void {
    const snake = EVENTS[event].snake;
    const where = `${source.label}:${snake}[${index}]`;
    const group = asRecord(raw);
    if (!group || !Array.isArray(group.hooks)) {
      this.note("invalid", source.path, where, "a matcher group without a hooks list never runs");
      return;
    }
    const matcherValue = group.matcher;
    if (matcherValue !== undefined && matcherValue !== null && typeof matcherValue !== "string") {
      this.note("invalid", source.path, where, "matcher is not a string");
      return;
    }
    const matcher = typeof matcherValue === "string" ? matcherValue : undefined;
    const facts = EVENTS[event];
    if (matcher !== undefined && facts.matcher === "ignored" && !["", "*"].includes(matcher)) {
      this.note("skipped", source.path, where, `the matcher is ignored: ${event} hooks always run`);
    } else if (matcher !== undefined) {
      const grammar = event === "StopFailure" ? MATCHERS.stopFailure : MATCHERS.standard;
      const form = matcherForm(grammar, matcher);
      if (form.kind === "invalid") {
        this.note(
          "invalid",
          source.path,
          where,
          `matcher is not a valid expression: ${form.error}`,
        );
        return;
      }
    }
    group.hooks.forEach((handler, position) => {
      this.readHandler(source, event, `${where}.hooks[${position}]`, matcher, handler);
    });
  }

  readHandler(
    source: Source,
    event: GrokEvent,
    name: string,
    matcher: string | undefined,
    raw: unknown,
  ): boolean {
    const path = source.path;
    const spec = asRecord(raw);
    if (!spec) return this.note("invalid", path, name, "a handler is not an object");
    const type = spec.type;
    if (typeof type !== "string" || !type)
      return this.note("invalid", path, name, "type is required");
    const wantsFailClosed =
      HANDLER.failClosedKeys.some((key) => spec[key] === true) ||
      spec[HANDLER.onFailureKey] === HANDLER.onFailureBlock;
    if ((HANDLER.unsupportedTypes as readonly string[]).includes(type)) {
      const gates =
        wantsFailClosed &&
        EVENTS[event].failClosed &&
        !(asksFor(spec[HANDLER.skipKey]) && !source.enforced);
      this.note(
        "unsupported",
        path,
        name,
        gates
          ? `${type} hooks are not run by rosetta, and with failClosed every ${event} it selects is blocked`
          : `${type} hooks are not run by rosetta`,
      );
      if (!gates) return false;
      const handler: HookHandler = {
        harness: "grok",
        name,
        source: path,
        scope: source.scope,
        nativeEvent: event,
        matcher,
        type,
        command: `${type} hook`,
        identity: JSON.stringify(spec),
        timeoutMs: undefined,
        execution: "sync",
        failClosed: true,
        folderTrust: "not-required",
        precedence: precedence(event, source.tier),
        unsupported: `rosetta does not run ${type} hooks`,
      };
      const own: GrokHandler = {
        event,
        args: undefined,
        env: {},
        file: undefined,
        command: "",
        root: this.root,
        runName: "",
        key: JSON.stringify([event, spec]),
        managedPolicy: source.enforced,
      };
      handlerData.set(handler, own);
      this.loaded.push({ handler, own, source, tier: source.tier, order: this.loaded.length });
      return true;
    }
    if (type !== HANDLER.runType)
      return this.note(
        "invalid",
        path,
        name,
        `not run: a hook type this build doesn't know (${type})`,
      );
    const command = spec.command;
    if (typeof command !== "string" || !command.trim())
      return this.note("invalid", path, name, "command is required");
    if (asksFor(spec[HANDLER.skipKey]) && !source.enforced)
      return this.note("skipped", path, name, "skipped: Grok does not support the if field");
    let args: string[] | undefined;
    if (spec.args !== undefined && spec.args !== null) {
      if (!Array.isArray(spec.args) || !spec.args.every((arg) => typeof arg === "string"))
        return this.note("invalid", path, name, "args is not a list of strings");
      args = [...(spec.args as string[])];
    }
    const env: Record<string, string> = {};
    if (spec.env !== undefined && spec.env !== null) {
      const record = asRecord(spec.env);
      if (!record || !Object.values(record).every((value) => typeof value === "string"))
        return this.note("invalid", path, name, "env is not a map of strings");
      for (const [key, value] of Object.entries(record as Record<string, string>)) {
        if (RUNNER.has(key)) {
          this.note("skipped", path, name, `env ${key} is reserved and was stripped`);
          continue;
        }
        env[key] = value;
      }
    }
    let seconds: number | undefined;
    if (spec.timeout !== undefined && spec.timeout !== null) {
      if (typeof spec.timeout !== "number" || !Number.isFinite(spec.timeout) || spec.timeout < 0)
        return this.note("invalid", path, name, "timeout is not a non-negative number of seconds");
      seconds = spec.timeout;
    }
    if (wantsFailClosed && !EVENTS[event].failClosed)
      this.note("skipped", path, name, `failClosed is ignored on ${event}`);
    const ignored = HANDLER.ignoredKeys.filter((key) => asksFor(spec[key]));
    if (ignored.length)
      this.note(
        "skipped",
        path,
        name,
        `ignored: ${ignored.join(", ")}; the hook runs in the foreground`,
      );

    const own = this.resolve(source, event, command, args, env);
    const failClosed = wantsFailClosed && EVENTS[event].failClosed;
    if (own.refused !== undefined && !failClosed)
      return this.note("invalid", path, name, own.refused);
    const handler: HookHandler = {
      harness: "grok",
      name,
      source: path,
      scope: source.scope,
      nativeEvent: event,
      matcher,
      type,
      command,
      identity: own.file ? (args ? JSON.stringify([own.file, ...args]) : own.file) : own.command,
      timeoutMs: timeoutMs(event, seconds, this.ctx.env),
      execution: "sync",
      failClosed,
      folderTrust: "not-required",
      precedence: precedence(event, source.tier),
      unsupported: own.refused,
    };
    handlerData.set(handler, own);
    this.loaded.push({ handler, own, source, tier: source.tier, order: this.loaded.length });
    return true;
  }

  resolve(
    source: Source,
    event: GrokEvent,
    command: string,
    args: readonly string[] | undefined,
    env: Readonly<Record<string, string>>,
  ): GrokHandler {
    const base = { event, args, env, root: this.root, runName: "", managedPolicy: source.enforced };
    const platform = this.ctx.platform;
    let file: string | undefined;
    let expanded = command;
    if (args) {
      file = resolveProgram(command.trim(), source.dir, this.root, this.ctx.env, platform);
    } else {
      expanded = substitute(command, (name) =>
        RUNNER.has(name) ? undefined : (env[name] ?? this.ctx.env[name]),
      );
      const path = singlePath(expanded);
      if (path !== undefined)
        file = resolveProgram(path, source.dir, this.root, this.ctx.env, platform);
    }
    const launch = file ? windowsLaunch(file, this.ctx.env, platform) : undefined;
    const key = JSON.stringify([
      event,
      file ?? expanded,
      args ?? null,
      Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]);
    return { ...base, file, command: expanded, key, via: launch?.via, refused: launch?.refused };
  }

  readFile(source: Source): void {
    const real = realOrResolved(source.path);
    if (this.seenFiles.has(real)) return;
    this.seenFiles.add(real);
    let text: string;
    try {
      text = readFileSync(source.path, "utf8");
    } catch (error) {
      this.note("invalid", source.path, undefined, `could not read: ${errorMessage(error)}`);
      return;
    }
    if (!text.replace(/^\uFEFF/, "").trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      this.note("invalid", source.path, undefined, `not valid JSON: ${errorMessage(error)}`);
      return;
    }
    const record = asRecord(parsed);
    if (!record) {
      this.note("invalid", source.path, undefined, "a hook file is not a JSON object");
      return;
    }
    this.readHooks(source, record.hooks);
  }

  readDir(dir: string, label: (stem: string) => string, scope: Scope): void {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of names) {
      if (entry.startsWith(".") || SOURCES.skippedSuffixes.some((end) => entry.endsWith(end)))
        continue;
      if (extname(entry) !== SOURCES.extension) continue;
      const path = join(dir, entry);
      if (!isFile(path)) continue;
      this.readFile({
        label: label(basename(entry, SOURCES.extension)),
        path,
        dir,
        scope,
        tier: SOURCES.hookFileTier,
        enforced: false,
        beforeTrust: false,
      });
    }
  }
}

function lines(path: string): string[] {
  try {
    return readFileSync(path, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  } catch {
    return [];
  }
}

function machinePath(ctx: HookDiscoveryContext, path: string): string {
  return ctx.systemRoot === undefined ? path : join(ctx.systemRoot, path);
}

function managedOnly(
  layers: ReadonlyArray<{ label: string; file: TomlFile; path: string }>,
  ctx: HookDiscoveryContext,
) {
  const engaged = (value: Record<string, unknown> | undefined) =>
    MANAGED_ONLY.keys.some((key) => value?.[key] !== undefined && value[key] !== false);
  for (const layer of layers) {
    if (layer.label === "user") continue;
    if (layer.file.kind === "ok" && engaged(layer.file.value)) return layer.path;
  }
  const listed = MANAGED_ONLY.claudeManagedSettings[ctx.platform];
  const claude = listed && machinePath(ctx, listed);
  if (claude && engaged(asRecord(readJson(claude)))) return claude;
  return undefined;
}

function folderTrustOn(
  layers: ReadonlyArray<{ label: string; file: TomlFile }>,
  env: Env,
): boolean {
  const setting = (file: TomlFile | undefined) =>
    file?.kind === "ok" ? asRecord(file.value[FOLDER_TRUST.table])?.[FOLDER_TRUST.key] : undefined;
  const requirements = layers.filter((layer) => layer.label.startsWith("requirements/"));
  const locked = requirements.some(
    (layer) =>
      layer.file.kind === "invalid" ||
      (setting(layer.file) !== undefined && setting(layer.file) !== false),
  );
  if (locked) return true;
  const variable = env[FOLDER_TRUST.env]?.trim().toLowerCase();
  if (variable !== undefined && (FOLDER_TRUST.offValues as readonly string[]).includes(variable))
    return false;
  const user = layers.find((layer) => layer.label === "user");
  return setting(user?.file) !== false;
}

function compatOff(config: TomlFile | undefined, vendor: string): boolean {
  if (config?.kind !== "ok") return false;
  const table = asRecord(config.value[DECLINED_HOOKS.compatTable]);
  return asRecord(table?.[vendor])?.[DECLINED_HOOKS.compatKey] === false;
}

export function discover(ctx: HookDiscoveryContext): HookDiscovery {
  const home = homePath(ctx);
  const ws = workspace(ctx);
  const collector = new Collector(ctx, ws.root);
  const layers = SOURCES.layers.map((layer) => {
    const dir = layer.dir === "system" ? machinePath(ctx, SOURCES.systemDir) : home;
    const path = join(dir, layer.file);
    return { ...layer, dir, path, file: readToml(ctx.parse, path) };
  });

  for (const layer of layers) {
    if (layer.file.kind === "invalid") {
      collector.note("invalid", layer.path, undefined, `not valid TOML: ${layer.file.error}`);
      continue;
    }
    if (layer.file.kind !== "ok") continue;
    collector.readHooks(
      {
        label: layer.label,
        path: layer.path,
        dir: layer.dir,
        scope: layer.scope,
        tier: layer.tier,
        enforced: layer.enforced,
        beforeTrust: layer.beforeTrust,
      },
      layer.file.value.hooks,
    );
  }

  const global = (stem: string) => `${SOURCES.globalPrefix}/${stem}`;
  collector.readDir(join(home, SOURCES.hooksDir), global, "user");
  const hooksPaths = join(home, SOURCES.hooksPathsFile);
  for (const target of lines(hooksPaths)) {
    if (!isAbsolute(target)) {
      collector.note("invalid", hooksPaths, target, "hooks-paths entries must be absolute");
      continue;
    }
    if (isDirectory(target)) collector.readDir(target, global, "user");
    else if (isFile(target))
      collector.readFile({
        label: global(parse(target).name),
        path: target,
        dir: dirname(target),
        scope: "user",
        tier: SOURCES.hookFileTier,
        enforced: false,
        beforeTrust: false,
      });
  }

  const userConfig = layers.find((layer) => layer.label === "user")?.file;
  const { claude, cursor } = DECLINED_HOOKS;
  const claudeOn = !compatOff(userConfig, claude.vendor);
  const readClaude = (dir: string, label: (stem: string) => string, scope: Scope) => {
    if (!claudeOn) return;
    for (const file of claude.files) {
      const path = join(dir, file);
      if (!isFile(path)) continue;
      collector.readFile({
        label: label(basename(file, SOURCES.extension)),
        path,
        dir: ws.root,
        scope,
        tier: SOURCES.hookFileTier,
        enforced: false,
        beforeTrust: false,
      });
    }
  };
  readClaude(ctx.homeDir, global, "user");

  if (ws.unopenable !== undefined && !ws.noProjectHooks)
    collector.note(
      "invalid",
      join(ws.root, WORKSPACE.repoMarker.name),
      undefined,
      `no project hooks load: git cannot open the repository (${ws.unopenable})`,
    );
  if (!ws.noProjectHooks && ws.unopenable === undefined) {
    const projectLabel = (dir: string) => {
      const below = relative(ws.root, dir).split("\\").join("/");
      return (stem: string) => `${SOURCES.projectPrefix}/${below ? `${below}/` : ""}${stem}`;
    };
    for (const dir of ws.dirs)
      collector.readDir(join(dir, SOURCES.projectHooksDir), projectLabel(dir), "project");
    for (const dir of ws.dirs) readClaude(dir, projectLabel(dir), "project");
  }

  const declined = [
    ...(compatOff(userConfig, cursor.vendor)
      ? []
      : [ctx.homeDir, ws.root].flatMap((dir) => cursor.files.map((file) => join(dir, file)))),
    join(home, DECLINED_HOOKS.team),
  ];
  for (const path of new Set(declined))
    if (isFile(path))
      collector.note(
        "unsupported",
        path,
        undefined,
        "Grok reads hooks from this file; rosetta does not read Cursor or team hooks",
      );

  return finish(collector, ctx, ws, layers, home);
}

function finish(
  collector: Collector,
  ctx: HookDiscoveryContext,
  ws: ReturnType<typeof workspace>,
  layers: ReadonlyArray<{ label: string; file: TomlFile; path: string }>,
  home: string,
): HookDiscovery {
  const { loaded, diagnostics } = collector;
  const disabledNames = new Set(lines(join(home, SOURCES.disabledFile)));
  const pin = managedOnly(layers, ctx);
  const trustOn = folderTrustOn(layers, ctx.env);
  const trustedPlace = ws.cwd === realOrResolved(ctx.homeDir) || parse(ws.cwd).root === ws.cwd;
  const disabled = new Set<Loaded>();
  for (const entry of loaded) {
    if (!disabledNames.has(entry.handler.name) || entry.source.enforced) continue;
    for (const other of loaded) {
      if (other.source.enforced) continue;
      const same =
        other.own.key === entry.own.key && other.handler.matcher === entry.handler.matcher;
      const lower =
        other.tier < entry.tier || (other.tier === entry.tier && other.order >= entry.order);
      if (other === entry || (same && lower)) disabled.add(other);
    }
  }
  const handlers: HookHandler[] = [];
  const kept: Loaded[] = [];
  for (const entry of loaded) {
    const { handler, source } = entry;
    if (pin !== undefined && !source.enforced) {
      diagnostics.push(
        diagnostic(
          "disabled",
          source.path,
          handler.name,
          `hooks outside managed policy are disabled by ${pin}`,
        ),
      );
      continue;
    }
    if (disabled.has(entry)) {
      diagnostics.push(
        diagnostic("disabled", source.path, handler.name, "disabled in disabled-hooks"),
      );
      continue;
    }
    kept.push(entry);
  }
  const copies = new Map<string, Loaded[]>();
  for (const entry of kept)
    copies.set(entry.own.key, [...(copies.get(entry.own.key) ?? []), entry]);
  for (const group of copies.values()) {
    const winner = group.reduce((best, entry) => (entry.tier > best.tier ? entry : best));
    const failClosed = group.some((entry) => entry.handler.failClosed);
    for (const entry of group) {
      entry.handler.timeoutMs = winner.handler.timeoutMs;
      entry.handler.precedence = winner.handler.precedence;
      entry.handler.failClosed = failClosed;
      entry.own.runName = winner.handler.name;
      entry.own.managedPolicy = winner.source.enforced;
    }
  }
  for (const entry of kept) {
    const gated = ctx.interactive && trustOn && !trustedPlace && !entry.source.beforeTrust;
    entry.handler.folderTrust = gated ? "required" : "not-required";
    handlers.push(entry.handler);
  }
  return { handlers, diagnostics };
}
