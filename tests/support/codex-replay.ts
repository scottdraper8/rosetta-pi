import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate as nextTick } from "node:timers/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { stringify as tomlStringify } from "smol-toml";
import type { RegisterRosetta } from "../../src/harnesses/types.ts";
import { type CodexCapture, type CodexListedHook, placeholders } from "./captures.ts";
import { type CodexHook, codexHookHash } from "./codex.ts";
import { createTestEnv, type TestEnv } from "./env.ts";
import { saveTrust } from "./files.ts";
import { loadHarness } from "./harness.ts";
import { type HookReply, type HookRun, Recorder } from "./recorder.ts";
import { type StartOptions, startSession, type TestSession } from "./session.ts";
import { importSource } from "./source.ts";

export async function codexOnly(): Promise<ExtensionFactory> {
  const codex = await loadHarness("codex");
  const { registerRosetta } = await importSource<{ registerRosetta: RegisterRosetta }>(
    "rosetta.ts",
  );
  return (pi) => registerRosetta(pi, [codex]);
}

export interface ReplayedRun extends HookRun {
  event: string;
  mark: string | undefined;
}

export interface CodexReplay {
  env: TestEnv;
  session: TestSession;
  /** Every hook run in completion order. */
  runs: ReplayedRun[];
  /** What the model read as each tool result. */
  toolTexts: string[];
  /** Every model request's messages. */
  requests: Array<Array<{ role: string; text: string }>>;
  /** Where each captured placeholder lies in the replay. */
  pairs: Array<[string, string]>;
  local: (value: unknown) => unknown;
}

const markOf = (command: string): string | undefined => {
  const [node, script, mark] = command.split(" ");
  return node === "<node>" && script === "<recorder>" ? mark : undefined;
};

interface Placed {
  path: string;
  event: string;
  group: number;
  handler: number;
  matcher: string | undefined;
  hook: CodexHook;
}

/** Lays a captured scenario out in a fresh test environment, with Codex's trust records rebuilt for the replay's own commands, or kept as Codex wrote them for verbatim commands. */
export function layOut(
  capture: CodexCapture,
  options: { record?: boolean; verbatim?: boolean } = {},
) {
  const env = createTestEnv();
  saveTrust(env, env.repo, true);
  const codexHome = capture.codexHomeName ? join(env.root, capture.codexHomeName) : env.codexHome;
  if (capture.codexHomeName) {
    mkdirSync(codexHome, { recursive: true });
    process.env.CODEX_HOME = codexHome;
  }
  const recorder = options.record ? new Recorder(join(env.root, "hooks")) : undefined;
  const pairs: Array<[string, string]> = [
    ["<codex-home>", codexHome],
    ["<project>", env.repo],
    ["<home>", env.home],
    ["<capture>", env.root],
  ];
  const fromCapture = (value: unknown) => placeholders(value, pairs);
  for (const [file, text] of Object.entries(capture.files)) env.write(join(env.repo, file), text);
  for (const [file, text] of Object.entries(capture.codexHome ?? {}))
    env.write(join(codexHome, file), text);
  for (const [file, text] of Object.entries(capture.home ?? {}))
    env.write(join(env.home, file), text);
  for (const [file, text] of Object.entries(capture.outside ?? {}))
    env.write(join(env.root, file), text);
  for (const [link, target] of Object.entries(capture.links ?? {})) {
    mkdirSync(dirname(join(env.repo, link)), { recursive: true });
    symlinkSync(target, join(env.repo, link), "dir");
  }
  const placed: Placed[] = [];
  const marks = new Map<string, string | undefined>();
  const homeToml: Record<string, unknown> = {};
  const projectToml = new Map<string, Record<string, unknown>>();
  for (const [location, events] of Object.entries(capture.hookFiles)) {
    const slash = location.indexOf("/");
    const file = location.slice(slash + 1);
    const path = join(location.startsWith("home/") ? codexHome : env.repo, file);
    const table = Object.fromEntries(
      Object.entries(events).map(([event, groups]) => [
        event,
        groups.map((group, groupIndex) => ({
          ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
          hooks: group.hooks.map((captured, handlerIndex) => {
            const mark = markOf(String(captured.command));
            const runs = capture.hooks.filter((run) => run.event === event && run.mark === mark);
            const sequence: HookReply[] = runs.map((run) => ({
              ...(run.reply.stdout === undefined
                ? {}
                : {
                    stdout:
                      typeof run.reply.stdout === "string"
                        ? run.reply.stdout
                        : JSON.stringify(run.reply.stdout),
                  }),
              ...(run.reply.stderr === undefined ? {} : { stderr: run.reply.stderr }),
              ...(run.reply.exit === undefined ? {} : { exit: run.reply.exit }),
            }));
            const name = `${event}-${mark ?? "any"}`.replace(/[^A-Za-z0-9-]/g, "-");
            marks.set(name, mark);
            const command = options.verbatim
              ? (fromCapture(captured.command) as string)
              : (recorder?.script(name, { sequence }).command ?? `/bin/true ${mark ?? ""}`.trim());
            const { type: _type, command: _command, ...extra } = captured;
            const hook = { command, ...extra } as CodexHook;
            placed.push({
              path,
              event,
              group: groupIndex,
              handler: handlerIndex,
              matcher: group.matcher,
              hook,
            });
            return { type: "command", ...hook };
          }),
        })),
      ]),
    );
    if (path.endsWith(".json")) env.write(path, JSON.stringify({ hooks: table }, null, 2));
    else if (path === join(codexHome, "config.toml")) Object.assign(homeToml, table);
    else projectToml.set(path, table);
  }
  for (const [path, table] of projectToml) {
    const relative = path.slice(env.repo.length + 1);
    const before = capture.files[relative] ?? "";
    env.write(path, `${before}\n${tomlStringify({ hooks: table })}\n`);
  }
  const listed = capture.hookList?.after.hooks ?? [];
  const keyOf = (hook: Placed) =>
    `${hook.path}:${hook.event.replace(/[A-Z]/g, (c, i) => (i ? "_" : "") + c.toLowerCase())}:${hook.group}:${hook.handler}`;
  const byKey = new Map(placed.map((hook) => [keyOf(hook), hook]));
  const replayHash = (entry: CodexListedHook) => {
    const hook = byKey.get(fromCapture(entry.key) as string);
    return hook ? codexHookHash(hook.event, hook.matcher, hook.hook) : undefined;
  };
  const state: Record<string, Record<string, unknown>> = {};
  for (const [key, write] of Object.entries(capture.hookList?.writes ?? {})) {
    const own = listed.find((entry) => entry.key === key);
    if (!own) continue;
    const entry: Record<string, unknown> = {};
    if (typeof write.trusted_hash === "string" && options.verbatim)
      entry.trusted_hash = write.trusted_hash;
    else if (typeof write.trusted_hash === "string") {
      const source = listed.find((other) => other.currentHash === write.trusted_hash);
      const hash = source && replayHash(source);
      if (hash) entry.trusted_hash = hash;
    }
    if (write.enabled === false) entry.enabled = false;
    state[fromCapture(key) as string] = entry;
  }
  const projects =
    capture.projectTrust === "unset"
      ? ""
      : `[projects.${JSON.stringify(env.repo)}]\ntrust_level = "${capture.projectTrust}"\n`;
  const extra = capture.config
    .split("\n")
    .filter((line) => !/^model|^\[projects|^trust_level/.test(line))
    .join("\n")
    .trim();
  const hooks = Object.keys(homeToml).length || Object.keys(state).length;
  env.write(
    join(codexHome, "config.toml"),
    [
      extra,
      projects,
      hooks ? tomlStringify({ hooks: { ...homeToml, state } }) : "",
      capture.lateConfig ?? "",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  return { env, recorder, pairs, fromCapture, placed, marks };
}

export async function replayCodex(
  capture: CodexCapture,
  responses: (repo: string) => NonNullable<StartOptions["responses"]>,
  options: { tools?: string[]; extensions?: ExtensionFactory[] } = {},
): Promise<CodexReplay> {
  const { env, recorder, pairs, marks } = layOut(capture, { record: true });
  if (!recorder) throw new Error("no recorder");
  const cwd = placeholders(capture.cwd, pairs) as string;
  const session = await startSession({
    env,
    cwd,
    responses: responses(env.repo),
    extension: await codexOnly(),
    extensions: options.extensions ?? [],
    persist: true,
    tools: options.tools ?? ["read", "bash", "edit", "write"],
  });
  await session.prompt(capture.prompt ?? "go");
  await nextTick();
  await session.end();
  const scripts = new Map<string, HookRun[]>();
  const runs: ReplayedRun[] = [];
  for (const name of recorder.completionOrder()) {
    if (!scripts.has(name)) scripts.set(name, recorder.script(name).runs());
    const run = scripts.get(name)?.shift();
    if (!run) continue;
    runs.push({
      ...run,
      event: String(run.input?.hook_event_name ?? name.slice(0, name.indexOf("-"))),
      mark: marks.get(name),
    });
  }
  const local = (value: unknown) =>
    placeholders(
      value,
      pairs.map(([placeholder, path]) => [path, placeholder] as [string, string]),
    );
  return {
    env,
    session,
    runs,
    toolTexts: session.observed.toolResults.map((result) => result.text),
    requests: session.observed.requests,
    pairs,
    local,
  };
}
