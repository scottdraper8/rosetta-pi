import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asRecord, errorMessage, isDirectory, isFile, realOrResolved } from "../../shared.js";
import type {
  Diagnostic,
  HookDiscovery,
  HookDiscoveryContext,
  HookHandler,
  Scope,
} from "../types.js";
import { readToolMatcher, untranslatableRuns } from "./matcher.js";
import { antigravityHome, projectLevels } from "./paths.js";
import {
  type AntigravityEvent,
  CUSTOMIZATION,
  DECLINED,
  EVENTS,
  HOOKS,
  TIMEOUTS,
} from "./profile.js";

/** What rosetta keeps about each discovered handler beyond the shared fields. */
export interface AntigravityHandler {
  event: AntigravityEvent;
  /** The named hook (the hooks.json key) the handler belongs to. */
  hookName: string;
  homeDir: string;
}

export const handlerData = new WeakMap<HookHandler, AntigravityHandler>();

function diagnostic(
  kind: Diagnostic["kind"],
  path: string | undefined,
  subject: string | undefined,
  message: string,
): Diagnostic {
  return { harness: "antigravity", kind, path, subject, message };
}

function isEvent(name: string): name is AntigravityEvent {
  return Object.hasOwn(EVENTS, name);
}

/** `~/.gemini/config/hooks.json`, then every customization folder's hooks.json from the repository root to cwd. */
export function hookFiles(ctx: HookDiscoveryContext): Array<{ path: string; scope: Scope }> {
  const files = [{ path: join(antigravityHome(ctx).path, HOOKS.userFile), scope: "user" as Scope }];
  for (const level of projectLevels(ctx.cwd))
    for (const name of CUSTOMIZATION.dirs)
      files.push({ path: join(level, name, HOOKS.file), scope: "project" });
  const seen = new Set<string>();
  return files.filter((file) => {
    if (!isFile(file.path)) return false;
    const real = realOrResolved(file.path);
    if (seen.has(real)) return false;
    seen.add(real);
    return true;
  });
}

interface RawHandler {
  where: string;
  value: Record<string, unknown>;
  matcher: string | undefined;
}

interface ParsedSpec {
  name: string;
  enabled: boolean;
  events: Array<{ event: AntigravityEvent; handlers: RawHandler[] }>;
}

class FileError extends Error {}

function readHandler(value: unknown, where: string, matcher: string | undefined): RawHandler {
  const record = asRecord(value);
  if (!record) throw new FileError(`${where} is not an object`);
  const keys = HOOKS.handlerKeys;
  const type = record[keys.type];
  if (type !== undefined && type !== null && typeof type !== "string")
    throw new FileError(`${where}.type is not a string`);
  const kind = typeof type === "string" && type !== "" ? type : HOOKS.defaultType;
  if (kind === HOOKS.defaultType) {
    if (record[keys.model] !== undefined)
      throw new FileError(`${where}: command hook cannot specify 'model'`);
    if (typeof record[keys.command] !== "string" || record[keys.command] === "")
      throw new FileError(`${where}: command hook must specify 'command'`);
  } else if (kind !== HOOKS.promptType)
    throw new FileError(`${where}: unknown hook type ${JSON.stringify(kind)}`);
  const timeout = record[keys.timeout];
  if (
    timeout !== undefined &&
    timeout !== null &&
    (typeof timeout !== "number" || !Number.isInteger(timeout))
  )
    throw new FileError(`${where}.timeout is not an integer`);
  return { where, value: record, matcher };
}

/** Decodes one hooks.json the way json.Unmarshal into map[string]JSONHookSpec would; throws on what upstream rejects. */
function parseSpecs(data: unknown, diagnostics: Diagnostic[], path: string): ParsedSpec[] {
  const root = asRecord(data);
  if (!root) throw new FileError("hooks.json is not an object of named hooks");
  const specs: ParsedSpec[] = [];
  for (const [name, rawSpec] of Object.entries(root)) {
    const spec = asRecord(rawSpec);
    if (!spec) throw new FileError(`hook ${JSON.stringify(name)} is not an object`);
    const enabled = spec[HOOKS.enabledKey];
    if (enabled !== undefined && enabled !== null && typeof enabled !== "boolean")
      throw new FileError(`${name}.${HOOKS.enabledKey} is not a boolean`);
    const parsed: ParsedSpec = { name, enabled: enabled !== false, events: [] };
    for (const [key, list] of Object.entries(spec)) {
      if (key === HOOKS.enabledKey) continue;
      if (!isEvent(key)) {
        diagnostics.push(
          diagnostic(
            "skipped",
            path,
            `${name}.${key}`,
            `${key} is not an Antigravity hooks.json event; Antigravity ignores it`,
          ),
        );
        continue;
      }
      if (list === null) continue;
      if (!Array.isArray(list)) throw new FileError(`${name}.${key} is not a list`);
      const handlers: RawHandler[] = [];
      for (const [index, entry] of list.entries()) {
        const where = `${name}.${key}[${index}]`;
        if (!EVENTS[key].tool) {
          handlers.push(readHandler(entry, where, undefined));
          continue;
        }
        const group = asRecord(entry);
        if (!group) throw new FileError(`${where} is not an object`);
        const matcher = group[HOOKS.groupKeys.matcher];
        if (matcher !== undefined && matcher !== null && typeof matcher !== "string")
          throw new FileError(`${where}.matcher is not a string`);
        const hooks = group[HOOKS.groupKeys.hooks];
        if (hooks === undefined || hooks === null) {
          diagnostics.push(
            diagnostic(
              "skipped",
              path,
              where,
              `a ${key} entry is a matcher group with a hooks list; this one has none and runs nothing`,
            ),
          );
          continue;
        }
        if (!Array.isArray(hooks)) throw new FileError(`${where}.hooks is not a list`);
        for (const [hookIndex, hook] of hooks.entries())
          handlers.push(
            readHandler(
              hook,
              `${where}.hooks[${hookIndex}]`,
              (matcher as string | undefined) ?? "",
            ),
          );
      }
      parsed.events.push({ event: key, handlers });
    }
    specs.push(parsed);
  }
  return specs;
}

function readFile(path: string): { data: unknown } | { error: string } {
  try {
    return { data: JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/** Seconds as configured, 30 when absent, zero or negative; undefined when outside int32 (rejected). */
function timeoutMs(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value : 0;
  if (seconds < HOOKS.int32.min || seconds > HOOKS.int32.max) return undefined;
  return (seconds <= 0 ? TIMEOUTS.defaultSeconds : seconds) * 1000;
}

function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/**
 * Handlers from every hooks.json, ordered as Antigravity runs them: by hook name (byte order) across
 * all files, then file order, then array order. A file upstream would fail to decode yields nothing.
 */
export function discoverAntigravityHooks(ctx: HookDiscoveryContext): HookDiscovery {
  const diagnostics: Diagnostic[] = [];
  const pending: Array<{
    name: string;
    order: number;
    handler: HookHandler;
    data: AntigravityHandler;
  }> = [];
  let order = 0;
  for (const file of hookFiles(ctx)) {
    const read = readFile(file.path);
    if ("error" in read) {
      diagnostics.push(
        diagnostic("invalid", file.path, undefined, `failed to parse hooks.json: ${read.error}`),
      );
      continue;
    }
    const local: Diagnostic[] = [];
    let specs: ParsedSpec[];
    try {
      specs = parseSpecs(read.data, local, file.path);
    } catch (error) {
      if (!(error instanceof FileError)) throw error;
      diagnostics.push(
        diagnostic(
          "invalid",
          file.path,
          undefined,
          `failed to parse hooks.json: ${error.message}; none of its hooks run`,
        ),
      );
      continue;
    }
    diagnostics.push(...local);
    for (const spec of specs) {
      for (const { event, handlers } of spec.events) {
        for (const raw of handlers) {
          const problem = (kind: Diagnostic["kind"], message: string) =>
            diagnostics.push(diagnostic(kind, file.path, raw.where, message));
          const keys = HOOKS.handlerKeys;
          const type =
            typeof raw.value[keys.type] === "string" && raw.value[keys.type] !== ""
              ? raw.value[keys.type]
              : HOOKS.defaultType;
          const timeout = timeoutMs(raw.value[keys.timeout]);
          if (timeout === undefined) {
            problem("invalid", "timeout is outside the int32 range");
            continue;
          }
          if (type === HOOKS.promptType) {
            const model = raw.value[keys.model];
            if ((HOOKS.promptRejected as readonly string[]).includes(event))
              problem("invalid", `prompt hooks are not supported for the ${event} event`);
            else if (typeof raw.value[keys.prompt] !== "string" || raw.value[keys.prompt] === "")
              problem("invalid", "prompt hook must specify 'prompt'");
            else if (
              model !== undefined &&
              model !== "" &&
              !(HOOKS.promptModels as readonly unknown[]).includes(model)
            )
              problem(
                "invalid",
                `unsupported model: ${JSON.stringify(model)}, must be one of ${HOOKS.promptModels.join(", ")}`,
              );
            else problem("unsupported", DECLINED.promptHooks);
            continue;
          }
          for (const key of HOOKS.foreignKeys)
            if (raw.value[key] !== undefined)
              problem("skipped", `${key} is not an Antigravity handler key; it is ignored`);
          if (!spec.enabled) {
            problem("disabled", `not run: hook ${JSON.stringify(spec.name)} sets enabled: false`);
            continue;
          }
          const matcher = readToolMatcher(raw.matcher);
          if (matcher.kind === "invalid")
            problem(
              "invalid",
              `matcher ${JSON.stringify(raw.matcher)} is not valid RE2 (${matcher.error}); Antigravity logs it and this ${event} group never runs`,
            );
          else if (matcher.kind === "untranslatable")
            problem(
              "unsupported",
              `rosetta cannot evaluate matcher ${JSON.stringify(raw.matcher)} (${matcher.error}); ${
                untranslatableRuns(event)
                  ? `this ${event} hook runs for every tool call so its guard is not skipped`
                  : `this ${event} hook does not run`
              }`,
            );
          const command = raw.value[keys.command] as string;
          const handler: HookHandler = {
            harness: "antigravity",
            name: `${spec.name}:${raw.where.slice(spec.name.length + 1)}#${order + 1}`,
            source: file.path,
            scope: file.scope,
            nativeEvent: event,
            matcher: raw.matcher,
            type: HOOKS.defaultType,
            command,
            identity: command,
            timeoutMs: timeout,
            execution: "sync",
            failClosed: false,
            folderTrust: "not-required",
            precedence: file.scope === "project" ? 2 : 1,
            unsupported: undefined,
          };
          pending.push({
            name: spec.name,
            order: order++,
            handler,
            data: { event, hookName: spec.name, homeDir: ctx.homeDir },
          });
        }
      }
    }
  }
  pending.sort((a, b) => byteOrder(a.name, b.name) || a.order - b.order);
  for (const item of pending) handlerData.set(item.handler, item.data);
  const handlers = pending.map((item) => item.handler);
  const plugins = join(antigravityHome(ctx).path, DECLINED.plugins.userDir);
  if (isDirectory(plugins))
    diagnostics.push(diagnostic("unsupported", plugins, "plugins", DECLINED.plugins.message));
  return { handlers, diagnostics };
}

/** The directory holding the handler's hooks.json, where Antigravity runs it. */
export function hookDir(handler: HookHandler): string {
  return dirname(handler.source);
}
