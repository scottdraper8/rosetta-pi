import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { RegisterRosetta } from "../../src/harnesses/types.ts";
import { type Capture, capturedPayloads, grokCapture, placeholders } from "../support/captures.ts";
import { createTestEnv, type TestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { loadHarness } from "../support/harness.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, type StartOptions, startSession, toolTurn } from "../support/session.ts";
import { importSource } from "../support/source.ts";

const envs: TestEnv[] = [];
after(() => {
  for (const env of envs) env.dispose();
});

const ALL_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionDenied",
  "Stop",
  "StopFailure",
  "StopCancelled",
  "Notification",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "SessionEnd",
];

async function grokOnly(): Promise<ExtensionFactory> {
  const grok = await loadHarness("grok");
  const { registerRosetta } = await importSource<{ registerRosetta: RegisterRosetta }>(
    "rosetta.ts",
  );
  return (pi) => registerRosetta(pi, [grok]);
}

interface Replay {
  env: TestEnv;
  payloads: Record<string, unknown>[];
  names: string[];
  cwds: string[];
  texts: string[];
  requests: { role: string; text: string }[][];
}

async function replay(
  capture: Capture,
  responses: (repo: string) => NonNullable<StartOptions["responses"]>,
  options: {
    events?: Record<string, Array<{ matcher?: string }>>;
    replies?: Record<string, string>;
    hookFile?: string;
    cwd?: string;
    tools?: string[];
  } = {},
): Promise<Replay> {
  const env = createTestEnv();
  envs.push(env);
  saveTrust(env, env.repo, true);
  for (const [file, text] of Object.entries(capture.files)) env.write(join(env.repo, file), text);
  const recorder = new Recorder(join(env.root, "hooks"));
  const scripts = new Map<string, string>();
  const handler = (event: string) => {
    const reply = options.replies?.[event];
    const key = reply === undefined ? "record" : `record-${event}`;
    if (!scripts.has(key)) scripts.set(key, recorder.script(key, { stdout: reply ?? "" }).command);
    return scripts.get(key) as string;
  };
  const events = options.events ?? Object.fromEntries(ALL_EVENTS.map((event) => [event, [{}]]));
  const hooks = Object.fromEntries(
    Object.entries(events).map(([event, groups]) => [
      event,
      groups.map((group) => ({
        ...group,
        hooks: [{ type: "command", command: handler(event) }],
      })),
    ]),
  );
  env.write(
    join(env.repo, options.hookFile ?? ".grok/hooks/capture.json"),
    JSON.stringify({ hooks }),
  );
  const session = await startSession({
    env,
    cwd: join(env.repo, options.cwd ?? ""),
    responses: responses(env.repo),
    extension: await grokOnly(),
    persist: true,
    tools: options.tools ?? ["read", "bash", "edit", "write", "grep", "find", "ls"],
  });
  await session.prompt(capture.prompt ?? "go");
  await nextTick();
  await session.end();
  const runs = [...scripts.keys()]
    .flatMap((key) => recorder.script(key).runs())
    .map((run) => ({ run, input: run.input ?? {} }));
  return {
    env,
    payloads: runs.map(({ input }) => input),
    names: runs.map(({ run }) => run.env.GROK_HOOK_NAME ?? ""),
    cwds: runs.map(({ run }) => run.cwd),
    texts: session.session.messages
      .filter((message) => message.role === "toolResult")
      .map((message) =>
        (message.content as Array<{ type: string; text?: string }>)
          .map((part) => part.text ?? "")
          .join(""),
      ),
    requests: session.observed.requests,
  };
}

const keysOf = (value: unknown) => Object.keys(value as Record<string, unknown>);
const byEvent = (payloads: Record<string, unknown>[], event: string) =>
  payloads.filter((payload) => payload.hookEventName === event);

function sameKeys(rosetta: Replay, capture: Capture, event: string) {
  const ours = byEvent(rosetta.payloads, event);
  const theirs = capturedPayloads(capture, event);
  assert.equal(ours.length, theirs.length, `${event} fired as often as in the capture`);
  for (const [index, payload] of theirs.entries())
    assert.deepEqual(keysOf(ours[index]), keysOf(payload), `${event}[${index}] keys and order`);
}

test("GK-17 GK-19 X-22@grok: every Grok event of a shell turn sends the captured keys in the captured order, with permissionMode default at SessionStart and bypassPermissions after, and a session-end Stop with only reason shutdown and stopHookActive false (oracle: grok 2.0.30 capture lifecycle)", async () => {
  const capture = grokCapture("lifecycle");
  const rosetta = await replay(capture, () => [
    toolTurn("bash", { command: "cat notes.txt" }),
    reply("hello"),
  ]);
  for (const event of [
    "session_start",
    "user_prompt_submit",
    "pre_tool_use",
    "post_tool_use",
    "session_end",
    "stop",
  ])
    sameKeys(rosetta, capture, event);
  const start = byEvent(rosetta.payloads, "session_start")[0];
  assert.equal(start?.permissionMode, "default");
  assert.equal(start?.source, "new");
  for (const payload of rosetta.payloads.filter((p) => p.hookEventName !== "session_start"))
    assert.equal(payload.permissionMode, "bypassPermissions", String(payload.hookEventName));
  const stops = byEvent(rosetta.payloads, "stop");
  assert.deepEqual(
    stops.map((stop) => [stop.reason, stop.stopHookActive]),
    capturedPayloads(capture, "stop").map((stop) => [stop.reason, stop.stopHookActive]),
  );
});

function toolEvents(rosetta: Replay, event: string, tool: string) {
  return byEvent(rosetta.payloads, event).filter((payload) => payload.toolName === tool);
}

function capturedTool(capture: Capture, event: string, tool: string) {
  return capturedPayloads(capture, event).filter((payload) => payload.toolName === tool);
}

test("GK-13 GK-14 GK-15 GK-16 GK-17 GK-21: Pi's read, write, edit, grep and ls reach Grok hooks as read_file, write, search_replace, grep and list_dir with the captured toolInput, PreToolUse resolvedPath, and toolResult objects equal to the captured ones (oracle: grok 2.0.30 capture file-tools-detail)", async () => {
  const capture = grokCapture("file-tools-detail");
  const rosetta = await replay(
    capture,
    (repo) => [
      toolTurn("read", { path: join(repo, "lines.txt") }),
      toolTurn("write", { path: join(repo, "old.txt"), content: "after" }),
      toolTurn("edit", {
        path: join(repo, "lines.txt"),
        edits: [{ oldText: "line 6", newText: "LINE SIX" }],
      }),
      toolTurn("grep", { pattern: "alpha", path: join(repo, "src") }),
      toolTurn("ls", { path: repo }),
      reply("DONE"),
    ],
    { events: { PreToolUse: [{}], PostToolUse: [{}] } },
  );
  const local = (value: unknown) => placeholders(value, [[rosetta.env.repo, "<project>"]]);
  for (const tool of ["read_file", "write", "search_replace", "grep", "list_dir"]) {
    const [pre] = toolEvents(rosetta, "pre_tool_use", tool);
    const [post] = toolEvents(rosetta, "post_tool_use", tool);
    const [capturedPre] = capturedTool(capture, "pre_tool_use", tool);
    const [capturedPost] = capturedTool(capture, "post_tool_use", tool);
    assert.ok(pre && post && capturedPre && capturedPost, `${tool} fired before and after`);
    assert.deepEqual(keysOf(pre), keysOf(capturedPre), `${tool} PreToolUse keys`);
    assert.deepEqual(keysOf(post), keysOf(capturedPost), `${tool} PostToolUse keys`);
    assert.deepEqual(
      Object.fromEntries(Object.entries(local(pre.toolInput) as object).sort()),
      Object.fromEntries(Object.entries(capturedPre.toolInput as object).sort()),
      `${tool} toolInput`,
    );
    assert.equal(local(pre.resolvedPath), capturedPre.resolvedPath, `${tool} resolvedPath`);
    if (tool !== "list_dir")
      assert.deepEqual(local(post.toolResult), capturedPost.toolResult, `${tool} toolResult`);
  }
  const [list] = toolEvents(rosetta, "post_tool_use", "list_dir");
  const [capturedList] = capturedTool(capture, "post_tool_use", "list_dir");
  assert.ok(list && capturedList, "list_dir ran in both");
  const shown = (local(list.toolResult) as { success: Record<string, unknown> }).success;
  const captured = (capturedList.toolResult as { success: Record<string, unknown> }).success;
  assert.deepEqual(keysOf(shown), keysOf(captured), "list_dir result keys");
  assert.equal(shown.pattern, captured.pattern);
  assert.equal(shown.path, captured.path);
  assert.equal(shown.totalFiles, (shown.files as unknown[]).length);
});

function replyOf(capture: Capture, event: string): string {
  const found = capture.hooks.find(
    (hook) => hook.event === event && hook.reply.stdout !== undefined,
  );
  assert.ok(found, `the capture's ${event} hook replied`);
  return JSON.stringify(found.reply.stdout);
}

test("GK-33 GK-46 GK-19 X-25@grok: a PreToolUse continue false refuses the call with Grok's fixed text, ends the turn without a Stop, and sends StopCancelled with the captured keys and reasonDetails '<hook name>: <stopReason>' (oracle: grok 2.0.30 capture pre-tool-continue-false)", async () => {
  const capture = grokCapture("pre-tool-continue-false");
  const rosetta = await replay(
    capture,
    () => [toolTurn("bash", { command: "cat notes.txt" }), reply("never")],
    {
      events: { PreToolUse: [{}], PostToolUse: [{}], Stop: [{}], StopCancelled: [{}] },
      replies: { PreToolUse: replyOf(capture, "pre_tool_use") },
    },
  );
  assert.deepEqual(rosetta.texts, ["Hook stopped the agent before this call ran."]);
  for (const event of ["pre_tool_use", "stop_cancelled", "stop"]) sameKeys(rosetta, capture, event);
  const [cancelled] = byEvent(rosetta.payloads, "stop_cancelled");
  const [captured] = capturedPayloads(capture, "stop_cancelled");
  for (const key of ["reason", "cancelledBy", "reasonDetails"])
    assert.equal(cancelled?.[key], captured?.[key], key);
});

test("GK-12 GK-46 X-32@grok: a run_terminal_command updatedInput without description is refused with Grok's schema text, and one that keeps description runs and reaches PostToolUse as the rewritten input (oracle: grok 2.0.30 captures pre-tool-updated-input and pre-tool-updated-input-kept)", async () => {
  const refused = grokCapture("pre-tool-updated-input");
  const kept = grokCapture("pre-tool-updated-input-kept");
  const events = { PreToolUse: [{ matcher: "run_terminal_command" }], PostToolUse: [{}] };
  const turn = () => [toolTurn("bash", { command: "cat notes.txt" }), reply("done")];
  const first = await replay(refused, turn, {
    events,
    replies: { PreToolUse: replyOf(refused, "pre_tool_use") },
  });
  assert.deepEqual(first.texts, [
    "Hook denied: the updatedInput failed the tool's schema: missing field `description`",
  ]);
  assert.equal(byEvent(first.payloads, "post_tool_use").length, 0, "the refused call never ran");
  const second = await replay(kept, turn, {
    events,
    replies: { PreToolUse: replyOf(kept, "pre_tool_use") },
  });
  const [post] = byEvent(second.payloads, "post_tool_use");
  const [capturedPost] = capturedPayloads(kept, "post_tool_use");
  assert.deepEqual(post?.toolInput, capturedPost?.toolInput);
  assert.equal(second.texts[0]?.trim(), "REWRITTEN-BY-CAPTURE-HOOK");
});

test("GK-19 GK-22 X-25@grok: a UserPromptSubmit block sends StopCancelled with the captured keys, reason hook_blocked and reasonDetails '<hook name>: <reason>', and no transcriptPath before a reply exists (oracle: grok 2.0.30 capture prompt-block)", async () => {
  const capture = grokCapture("prompt-block");
  const rosetta = await replay(capture, () => [reply("never")], {
    events: { UserPromptSubmit: [{}], Stop: [{}], StopCancelled: [{}], SessionEnd: [{}] },
    replies: { UserPromptSubmit: replyOf(capture, "user_prompt_submit") },
  });
  for (const event of ["user_prompt_submit", "stop_cancelled", "session_end", "stop"])
    sameKeys(rosetta, capture, event);
  const [cancelled] = byEvent(rosetta.payloads, "stop_cancelled");
  const [captured] = capturedPayloads(capture, "stop_cancelled");
  for (const key of ["reason", "cancelledBy", "reasonDetails"])
    assert.equal(cancelled?.[key], captured?.[key], key);
});

test("X-29@grok GK-23: a Stop hook that always blocks continues the turn 8 times, each continuation reaching the model as 'Stop hook feedback: <reason>', and is not run a ninth time; the session-end Stop then reports stopHookActive false (oracle: grok 2.0.30 capture stop-block)", async () => {
  const capture = grokCapture("stop-block");
  const rosetta = await replay(
    capture,
    () => [reply("START"), ...Array.from({ length: 9 }, () => reply("AGAIN"))],
    { events: { Stop: [{}] }, replies: { Stop: replyOf(capture, "stop") } },
  );
  sameKeys(rosetta, capture, "stop");
  assert.deepEqual(
    byEvent(rosetta.payloads, "stop").map((stop) => [stop.reason, stop.stopHookActive]),
    capturedPayloads(capture, "stop").map((stop) => [stop.reason, stop.stopHookActive]),
  );
  assert.equal(rosetta.requests.length, 9, "the first reply and 8 continuations");
  const feedback = rosetta.requests.at(-1)?.filter((message) => message.role === "user") ?? [];
  assert.equal(feedback.at(-1)?.text, "Stop hook feedback: Reply with the single word AGAIN.");
});

test('GK-21 GK-31: a shell command that exits 1 raises PostToolUse, not PostToolUseFailure, with the captured Bash toolResult keys and output_for_prompt \'{"output":…,"exitCode":1}\' (oracle: grok 2.0.30 capture bash-nonzero)', async () => {
  const capture = grokCapture("bash-nonzero");
  const rosetta = await replay(
    capture,
    () => [toolTurn("bash", { command: "test -e missing-capture-file" }), reply("1")],
    { events: { PostToolUse: [{}], PostToolUseFailure: [{}] } },
  );
  sameKeys(rosetta, capture, "post_tool_use");
  assert.equal(byEvent(rosetta.payloads, "post_tool_use_failure").length, 0);
  const [post] = byEvent(rosetta.payloads, "post_tool_use");
  const [captured] = capturedPayloads(capture, "post_tool_use");
  const result = post?.toolResult as Record<string, unknown>;
  assert.deepEqual(keysOf(result), keysOf(captured?.toolResult));
  assert.equal(result.exit_code, 1);
  assert.equal(JSON.parse(result.output_for_prompt as string).exitCode, 1);
});

test("GK-6 GK-34 H3: a project .claude/settings.json hook runs as a Grok hook named project/settings with the Grok payload, its Bash matcher selecting run_terminal_command (oracle: grok 2.0.30 capture claude-settings-hooks)", async () => {
  const capture = grokCapture("claude-settings-hooks");
  const rosetta = await replay(
    capture,
    () => [toolTurn("bash", { command: "cat notes.txt" }), reply("hello")],
    {
      hookFile: ".claude/settings.json",
      events: { PreToolUse: [{ matcher: "Bash" }], PostToolUse: [{ matcher: "Bash" }] },
    },
  );
  sameKeys(rosetta, capture, "pre_tool_use");
  sameKeys(rosetta, capture, "post_tool_use");
  assert.deepEqual(
    rosetta.names,
    capture.hooks.map((hook) => hook.env.GROK_HOOK_NAME),
  );
});

test("X-12@grok X-16@grok: launched in a subfolder, a Grok hook runs in the workspace root with cwd the launch folder and workspaceRoot the root (oracle: grok 2.0.30 capture hook-cwd)", async () => {
  const capture = grokCapture("hook-cwd");
  const rosetta = await replay(capture, () => [toolTurn("bash", { command: "pwd" }), reply("ok")], {
    events: { SessionStart: [{}], PreToolUse: [{}] },
    cwd: "pkg/inner",
  });
  const local = (value: unknown) => placeholders(value, [[rosetta.env.repo, "<project>"]]);
  for (const event of ["session_start", "pre_tool_use"]) {
    sameKeys(rosetta, capture, event);
    const [ours] = byEvent(rosetta.payloads, event);
    const [theirs] = capturedPayloads(capture, event);
    assert.equal(local(ours?.cwd), theirs?.cwd);
    assert.equal(local(ours?.workspaceRoot), theirs?.workspaceRoot);
  }
  assert.deepEqual(
    rosetta.cwds.map((cwd) => local(cwd)),
    capture.hooks.map((hook) => hook.cwd),
  );
});
