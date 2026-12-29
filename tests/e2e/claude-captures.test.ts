import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { RegisterRosetta } from "../../src/harnesses/types.ts";
import {
  type CapturedHook,
  type ClaudeCapture,
  capturedPayloads,
  claudeCapture,
  placeholders,
} from "../support/captures.ts";
import { createTestEnv, type TestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { loadHarness } from "../support/harness.ts";
import { reply, type StartOptions, startSession, toolTurn } from "../support/session.ts";
import { importSource, repoRoot } from "../support/source.ts";

const envs: TestEnv[] = [];
after(() => {
  for (const env of envs) env.dispose();
  delete process.env.CAPTURE_DIR;
});

const RECORDER = join(repoRoot, "scripts", "capture", "recorder.mjs");

async function claudeOnly(): Promise<ExtensionFactory> {
  const claude = await loadHarness("claude");
  const { registerRosetta } = await importSource<{ registerRosetta: RegisterRosetta }>(
    "rosetta.ts",
  );
  return (pi) => registerRosetta(pi, [claude]);
}

const echoTool: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "mcp__capture__echo",
    label: "Echo",
    description: "Echo the text back",
    parameters: Type.Object({ text: Type.String() }),
    async execute(_id, params) {
      return { content: [{ type: "text", text: params.text }], details: {} };
    },
  });
};

type Steps = NonNullable<StartOptions["responses"]>;

interface Replay {
  env: TestEnv;
  runs: CapturedHook[];
  texts: string[];
  parts: string[][];
  requests: { role: string; text: string }[][];
  systemPrompts: string[];
  notifications: string[];
}

function replyTable(capture: ClaudeCapture): Record<string, CapturedHook["reply"][]> {
  const table: Record<string, CapturedHook["reply"][]> = {};
  for (const hook of capture.hooks) {
    const key = `${hook.mark}/${hook.event}`;
    const list = table[key] ?? [];
    list[hook.index] = hook.reply;
    table[key] = list;
  }
  return table;
}

async function replay(
  capture: ClaudeCapture,
  responses: (repo: string) => Steps,
  options: { tools?: string[]; extensions?: ExtensionFactory[]; ui?: boolean } = {},
): Promise<Replay> {
  const env = createTestEnv();
  envs.push(env);
  saveTrust(env, env.repo, true);
  const local = (path: string) => path.replace("<project>", env.repo).replace("<home>", env.home);
  for (const [file, text] of Object.entries(capture.files)) env.write(join(env.repo, file), text);
  const dir = join(env.root, "capture");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "replies.json"), JSON.stringify(replyTable(capture)));
  process.env.CAPTURE_DIR = dir;
  const pairs: [string, string][] = [
    ["<node>", process.execPath],
    ["<recorder>", RECORDER],
    ["<project>", env.repo],
    ["<home>", env.home],
  ];
  for (const [file, settings] of Object.entries(capture.settings))
    env.write(local(file), JSON.stringify(placeholders(settings, pairs)));
  const medium = (steps: Steps): Steps =>
    steps.map((step) => ({ ...step, providerThinkingLevel: "medium" }) as Steps[number]);
  const session = await startSession({
    env,
    cwd: local(capture.cwd),
    responses: medium(responses(env.repo)),
    extension: await claudeOnly(),
    extensions: options.extensions ?? [],
    persist: true,
    ...(options.ui ? { confirm: false } : { mode: "print" as const }),
    tools: options.tools ?? ["read", "bash", "edit", "write", "grep", "find", "ls"],
  });
  await session.prompt(capture.prompt);
  await nextTick();
  await session.end();
  const records = join(dir, "records.jsonl");
  const back: [string, string][] = [
    [process.execPath, "<node>"],
    [RECORDER, "<recorder>"],
    [env.repo, "<project>"],
    [env.home, "<home>"],
  ];
  const runs = existsSync(records)
    ? readFileSync(records, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const record = JSON.parse(line) as CapturedHook & { stdin: string };
          const { stdin, ...rest } = record;
          return placeholders({ ...rest, payload: JSON.parse(stdin) }, back) as CapturedHook;
        })
    : [];
  const parts = session.session.messages
    .filter((message) => message.role === "toolResult")
    .map((message) =>
      (message.content as Array<{ type: string; text?: string }>).map(
        (part) => placeholders(part.text ?? "", back) as string,
      ),
    );
  return {
    env,
    runs,
    texts: parts.map((list) => list.join("")),
    parts,
    requests: session.observed.requests.map(
      (messages) => placeholders(messages, back) as { role: string; text: string }[],
    ),
    systemPrompts: session.observed.systemPrompts,
    notifications: placeholders(session.notifications, back) as string[],
  };
}

const keysOf = (value: unknown) => Object.keys(value as Record<string, unknown>);
const ofEvent = (runs: CapturedHook[], event: string) =>
  runs.filter((run) => run.event === event).map((run) => run.payload);

function sameKeys(rosetta: Replay, capture: ClaudeCapture, event: string) {
  const ours = ofEvent(rosetta.runs, event);
  const theirs = capturedPayloads(capture, event);
  assert.equal(ours.length, theirs.length, `${event} fired as often as in the capture`);
  for (const [index, payload] of theirs.entries())
    assert.deepEqual(keysOf(ours[index]), keysOf(payload), `${event}[${index}] keys and order`);
}

function capturedToolResult(capture: ClaudeCapture): string {
  for (const message of capture.messages) {
    const content = (message.message as { content?: unknown } | undefined)?.content;
    if (message.type !== "user" || !Array.isArray(content)) continue;
    for (const block of content as Array<Record<string, unknown>>)
      if (block.type === "tool_result" && typeof block.content === "string") return block.content;
  }
  assert.fail(`${capture.scenario} has a tool result`);
}

function resultOf(capture: ClaudeCapture): Record<string, unknown> {
  const result = capture.messages.find((message) => message.type === "result");
  assert.ok(result, `${capture.scenario} ended with a result`);
  return result;
}

const events = (runs: CapturedHook[]) => runs.map((run) => run.event);
const bash = (command: string) => toolTurn("bash", { command });

const BOUND = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "SessionEnd",
];

test("CC-27 CC-28 CC-29 CC-32 CC-44 CC-16: a shell turn raises the bound Claude events in the captured order with the captured payload keys in the captured order; effort and CLAUDE_EFFORT reach only PreToolUse, PostToolUse and Stop, CLAUDE_ENV_FILE only SessionStart, and CLAUDE_PROJECT_DIR every hook (oracle: claude 2.1.358 capture lifecycle)", async () => {
  const capture = claudeCapture("lifecycle");
  const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("hello")]);
  assert.deepEqual(
    events(rosetta.runs),
    events(capture.hooks).filter((event) => BOUND.includes(event)),
  );
  for (const event of BOUND) sameKeys(rosetta, capture, event);
  for (const [index, theirs] of capture.hooks
    .filter((hook) => BOUND.includes(hook.event))
    .entries()) {
    const ours = rosetta.runs[index] as CapturedHook;
    const pick = (run: CapturedHook) => ({
      cwd: run.cwd,
      payloadCwd: run.payload.cwd,
      permission: run.payload.permission_mode,
      effort: run.payload.effort,
      source: run.payload.source,
      reason: run.payload.reason,
      stopActive: run.payload.stop_hook_active,
      last: run.payload.last_assistant_message,
      tasks: run.payload.background_tasks,
      crons: run.payload.session_crons,
      projectDir: run.env.CLAUDE_PROJECT_DIR,
      effortEnv: run.env.CLAUDE_EFFORT,
      envFile: "CLAUDE_ENV_FILE" in run.env,
    });
    assert.deepEqual(pick(ours), pick(theirs), theirs.event);
  }
});

test("CC-21 CC-22 CC-23 CC-24 CC-25 CC-26 CC-30: Pi's read, write, edit, grep, find and bash reach PostToolUse as Read, Write, Edit, Grep, Glob and Bash with the captured tool_input and tool_response, the model's Bash description aside (oracle: claude 2.1.358 capture file-tools)", async () => {
  const capture = claudeCapture("file-tools");
  const rosetta = await replay(capture, (repo) => [
    toolTurn("read", { path: join(repo, "lines.txt") }),
    toolTurn("read", { path: join(repo, "old.txt") }),
    toolTurn("write", { path: join(repo, "old.txt"), content: "after" }),
    toolTurn("write", { path: join(repo, "new.txt"), content: "one" }),
    toolTurn("edit", {
      path: join(repo, "lines.txt"),
      edits: [{ oldText: "line 6", newText: "LINE SIX" }],
    }),
    toolTurn("grep", { pattern: "alpha", path: join(repo, "src") }),
    toolTurn("find", { pattern: "src/*.txt", path: repo }),
    bash("ls src"),
    reply("DONE"),
  ]);
  const ours = ofEvent(rosetta.runs, "PostToolUse");
  const theirs = capturedPayloads(capture, "PostToolUse");
  assert.equal(ours.length, theirs.length);
  const steady = (payload: Record<string, unknown>) => {
    const input = { ...(payload.tool_input as Record<string, unknown>) };
    delete input.description;
    const response = payload.tool_response as Record<string, unknown>;
    return {
      tool: payload.tool_name,
      input,
      response: "durationMs" in response ? { ...response, durationMs: "<number>" } : response,
    };
  };
  for (const [index, payload] of theirs.entries())
    assert.deepEqual(
      steady(ours[index] as Record<string, unknown>),
      steady(payload),
      String(index),
    );
});

test("CC-35 CC-33 CC-68: a PreToolUse deny, a legacy decision block and an exit 2 refuse the call, and the model reads the captured texts 'PreToolUse:Bash hook error: <reason>' and, for exit 2, '[<command>]: <stderr>' as the reason (oracle: claude 2.1.358 captures pre-tool-deny, pre-tool-legacy-block and pre-tool-exit-2)", async () => {
  for (const scenario of ["pre-tool-deny", "pre-tool-legacy-block", "pre-tool-exit-2"]) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("blocked")]);
    assert.deepEqual(rosetta.texts, [capturedToolResult(capture)], scenario);
    assert.deepEqual(events(rosetta.runs), events(capture.hooks), scenario);
  }
});

test("CC-35 X-19@claude: with no one to answer, a PreToolUse ask refuses the call with its reason as the whole tool result (oracle: claude 2.1.358 capture pre-tool-ask)", async () => {
  const capture = claudeCapture("pre-tool-ask");
  const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("asked")]);
  assert.deepEqual(rosetta.texts, [capturedToolResult(capture)]);
  assert.deepEqual(events(rosetta.runs), events(capture.hooks));
});

test("CC-35: a PreToolUse allow runs the call, and a legacy decision deny is no verdict, so the call runs too (oracle: claude 2.1.358 captures pre-tool-allow and pre-tool-legacy-deny)", async () => {
  for (const [scenario, command] of [
    ["pre-tool-allow", "touch made.txt"],
    ["pre-tool-legacy-deny", "cat notes.txt"],
  ] as const) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [bash(command), reply("ran")]);
    assert.deepEqual(events(rosetta.runs), events(capture.hooks), scenario);
    assert.deepEqual(
      ofEvent(rosetta.runs, "PostToolUse").map((payload) => payload.tool_response),
      capturedPayloads(capture, "PostToolUse").map((payload) => payload.tool_response),
      scenario,
    );
  }
});

test("CC-35: a PreToolUse defer ends the run before the call runs, with no PostToolUse and no Stop, and SessionEnd still fires (oracle: claude 2.1.358 capture pre-tool-defer)", async () => {
  const capture = claudeCapture("pre-tool-defer");
  assert.equal(resultOf(capture).terminal_reason, "tool_deferred");
  const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("never")]);
  assert.deepEqual(events(rosetta.runs), events(capture.hooks));
  assert.equal(rosetta.requests.length, 1, "the model was not asked again");
});

test("CC-36 X-32@claude: a PreToolUse updatedInput replaces the whole Bash input, and PostToolUse reports the replacement (oracle: claude 2.1.358 capture pre-tool-updated-input)", async () => {
  const capture = claudeCapture("pre-tool-updated-input");
  const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("done")]);
  assert.deepEqual(events(rosetta.runs), events(capture.hooks));
  assert.deepEqual(
    ofEvent(rosetta.runs, "PostToolUse").map((payload) => [
      payload.tool_input,
      payload.tool_response,
    ]),
    capturedPayloads(capture, "PostToolUse").map((payload) => [
      payload.tool_input,
      payload.tool_response,
    ]),
  );
});

test("CC-52: a PreToolUse continue false lets the call run and PostToolUse fire, then ends the turn without a Stop (oracle: claude 2.1.358 capture pre-tool-continue-false)", async () => {
  const capture = claudeCapture("pre-tool-continue-false");
  assert.equal(resultOf(capture).terminal_reason, "hook_stopped");
  const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("never")]);
  assert.deepEqual(events(rosetta.runs), events(capture.hooks));
  assert.deepEqual(
    rosetta.texts.map((text) => text.trimEnd()),
    [capturedToolResult(capture)],
  );
  assert.equal(rosetta.requests.length, 1, "the model was not asked again");
});

function contextTexts(capture: ClaudeCapture): string[] {
  return capture.context.flatMap((entry) => {
    const texts =
      typeof entry.text === "string"
        ? [entry.text]
        : Array.isArray(entry.excerpts)
          ? (entry.excerpts as string[])
          : [];
    return texts.map((text) => text.replace(/\n\n<total_tokens>.*<\/total_tokens>$/s, ""));
  });
}

test("CC-39 CC-37 CC-68: a PostToolUse block and a PostToolUse additionalContext leave the output in place and add the captured 'PostToolUse:Bash hook blocking error from command: …' and 'PostToolUse:Bash hook additional context: …' texts for the model (oracle: claude 2.1.358 captures post-tool-block and post-tool-context)", async () => {
  for (const scenario of ["post-tool-block", "post-tool-context"]) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("hello")]);
    const [note] = contextTexts(capture);
    assert.ok(note, `${scenario} captured the text the model read`);
    const [parts] = rosetta.parts;
    assert.deepEqual(
      parts?.map((part, index) => (index === 0 ? part.trimEnd() : part)),
      [capturedToolResult(capture), note],
      scenario,
    );
  }
});

test("CC-38: an object updatedToolOutput replaces a Bash result with its stdout, and a string one is ignored (oracle: claude 2.1.358 captures post-tool-updated-output and post-tool-updated-output-string)", async () => {
  for (const scenario of ["post-tool-updated-output", "post-tool-updated-output-string"]) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("done")]);
    assert.deepEqual(
      rosetta.texts.map((text) => text.trimEnd()),
      [capturedToolResult(capture)],
      scenario,
    );
  }
});

test("CC-38 X-31@claude CC-29: an MCP tool reaches PreToolUse and PostToolUse with mcp_server {name, source} last and tool_response a content array, and a string updatedMCPToolOutput replaces its result (oracle: claude 2.1.358 capture post-tool-mcp-output)", async () => {
  const capture = claudeCapture("post-tool-mcp-output");
  const rosetta = await replay(
    capture,
    () => [toolTurn("mcp__capture__echo", { text: "hello" }), reply("done")],
    { extensions: [echoTool], tools: ["mcp__capture__echo"] },
  );
  const mcp = (runs: Record<string, unknown>[]) =>
    runs.filter((payload) => payload.tool_name === "mcp__capture__echo");
  for (const event of ["PreToolUse", "PostToolUse"]) {
    const [ours] = mcp(ofEvent(rosetta.runs, event));
    const [theirs] = mcp(capturedPayloads(capture, event));
    assert.ok(ours && theirs, event);
    assert.deepEqual(keysOf(ours), keysOf(theirs), `${event} keys`);
    for (const key of ["tool_input", "tool_response", "mcp_server"])
      assert.deepEqual(ours[key], theirs[key], `${event} ${key}`);
  }
  assert.deepEqual(rosetta.texts, ["REPLACED-MCP-OUTPUT"]);
});

test("CC-31: a failing shell command raises PostToolUseFailure with the captured keys and an error of 'Exit code N' and then the command's output (oracle: claude 2.1.358 capture post-tool-failure)", async () => {
  const capture = claudeCapture("post-tool-failure");
  const rosetta = await replay(capture, () => [bash("ls missing-capture-file"), reply("1")]);
  sameKeys(rosetta, capture, "PostToolUseFailure");
  const [ours] = ofEvent(rosetta.runs, "PostToolUseFailure");
  const [theirs] = capturedPayloads(capture, "PostToolUseFailure");
  const shape = /^Exit code [1-9]\nls: .*missing-capture-file.*: No such file or directory$/;
  assert.match(String(theirs?.error), shape);
  assert.match(String(ours?.error), shape);
  assert.equal(ours?.is_interrupt, theirs?.is_interrupt);
});

test("CC-40 X-29@claude CC-68: a Stop hook that always blocks runs 9 times, continuing the turn 8 times with 'Stop hook feedback:\\n<reason>', and an exit 2 continues with '[<command>]: <stderr>' as the reason (oracle: claude 2.1.358 captures stop-block and stop-exit-2)", async () => {
  const blocking = claudeCapture("stop-block");
  const rosetta = await replay(blocking, () => [
    reply("START"),
    ...Array.from({ length: 9 }, () => reply("AGAIN")),
  ]);
  assert.deepEqual(
    ofEvent(rosetta.runs, "Stop").map((payload) => payload.stop_hook_active),
    capturedPayloads(blocking, "Stop").map((payload) => payload.stop_hook_active),
  );
  assert.equal(rosetta.requests.length, 9, "the first reply and 8 continuations");
  const feedback = (capture: ClaudeCapture) =>
    capture.messages.flatMap((message) => {
      const content = (message.message as { content?: unknown } | undefined)?.content;
      if (message.type !== "user" || !Array.isArray(content)) return [];
      return (content as Array<{ type: string; text?: string }>).flatMap((block) =>
        block.type === "text" && block.text ? [block.text] : [],
      );
    });
  const lastUser = (replay: Replay) =>
    replay.requests
      .at(-1)
      ?.filter((message) => message.role === "user")
      .at(-1)?.text;
  assert.equal(lastUser(rosetta), feedback(blocking).at(-1));
  const exit = claudeCapture("stop-exit-2");
  const second = await replay(exit, () => [reply("START"), reply("EXITTWO")]);
  assert.deepEqual(events(second.runs), events(exit.hooks));
  assert.equal(lastUser(second), feedback(exit).at(-1));
});

test("CC-51 CC-68: a Stop additionalContext without a block continues the turn once, the model reading it as a 'Stop hook additional context' system reminder (oracle: claude 2.1.358 capture stop-context)", async () => {
  const capture = claudeCapture("stop-context");
  const rosetta = await replay(capture, () => [reply("START"), reply("CONTEXT")]);
  assert.deepEqual(events(rosetta.runs), events(capture.hooks));
  const [reminder] = contextTexts(capture);
  assert.equal(
    rosetta.requests
      .at(-1)
      ?.filter((message) => message.role === "user")
      .at(-1)?.text,
    reminder,
  );
});

test("CC-41 CC-33: a UserPromptSubmit block or exit 2 rejects the prompt before any model call, with no Stop, while SessionEnd still fires; the exit 2 reason reads '[<command>]: <stderr>' (oracle: claude 2.1.358 captures prompt-block and prompt-exit-2)", async () => {
  for (const scenario of ["prompt-block", "prompt-exit-2"]) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [reply("never")], { ui: true });
    assert.equal(rosetta.requests.length, 0, scenario);
    assert.deepEqual(events(rosetta.runs), events(capture.hooks), scenario);
    const shown = String(resultOf(capture).result).split("\n")[1];
    assert.ok(shown, `${scenario} showed a reason`);
    assert.ok(
      rosetta.notifications.some((text) => text.endsWith(shown)),
      `${scenario}: ${rosetta.notifications.join(" | ")}`,
    );
  }
});

test("CC-34 CC-37 CC-68: UserPromptSubmit additionalContext and plain stdout both reach the model, worded as the captured 'UserPromptSubmit hook additional context: …' and 'UserPromptSubmit hook success: …' (oracle: claude 2.1.358 capture prompt-context)", async () => {
  const capture = claudeCapture("prompt-context");
  const rosetta = await replay(capture, () => [reply("PLANT-PROMPT-CONTEXT")]);
  const sent = rosetta.requests[0]?.map((message) => message.text).join("\n") ?? "";
  for (const text of contextTexts(capture)) assert.ok(sent.includes(text), text);
});

test("CC-37 CC-44: SessionStart additionalContext reaches the model as 'SessionStart hook additional context: …', and only the SessionStart hook gets CLAUDE_ENV_FILE (oracle: claude 2.1.358 capture session-start)", async () => {
  const capture = claudeCapture("session-start");
  const rosetta = await replay(capture, () => [bash("printenv CAPTURE_PLANTED_ENV"), reply("ok")]);
  const [text] = contextTexts(capture);
  assert.ok(text);
  assert.ok(rosetta.systemPrompts.at(-1)?.includes(text), "the system prompt carries the text");
  assert.deepEqual(
    rosetta.runs.map((run) => [run.event, "CLAUDE_ENV_FILE" in run.env]),
    capture.hooks.map((hook) => [hook.event, "CLAUDE_ENV_FILE" in hook.env]),
  );
});

const marks = (runs: CapturedHook[]) => runs.map((run) => `${run.event}/${run.mark}`).sort();

test("CC-13 CC-44 X-16@claude: launched in a subfolder, hooks come from the root settings.local.json and the launch folder's settings.json and settings.local.json, not the root settings.json, and run in the launch folder with CLAUDE_PROJECT_DIR and cwd the launch folder (oracle: claude 2.1.358 capture hook-cwd)", async () => {
  const capture = claudeCapture("hook-cwd");
  const rosetta = await replay(capture, () => [bash("pwd"), reply("ok")]);
  assert.deepEqual(marks(rosetta.runs), marks(capture.hooks));
  for (const run of rosetta.runs) {
    assert.equal(run.cwd, "<project>/pkg/inner");
    assert.equal(run.payload.cwd, "<project>/pkg/inner");
    assert.equal(run.env.CLAUDE_PROJECT_DIR, "<project>/pkg/inner");
  }
});

test("X-17@claude CC-14: the same handler in user and project settings runs once, disableAllHooks in project settings turns off user and project hooks, and a local false overrides it (oracle: claude 2.1.358 captures settings-dedupe, disable-all-hooks and disable-all-hooks-local-false)", async () => {
  for (const scenario of [
    "settings-dedupe",
    "disable-all-hooks",
    "disable-all-hooks-local-false",
  ]) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [bash("cat notes.txt"), reply("hello")]);
    assert.deepEqual(marks(rosetta.runs), marks(capture.hooks), scenario);
  }
});

test("CC-37 CC-68: PreToolUse and PostToolUseFailure additionalContext reach the model as the captured 'PreToolUse:Bash hook additional context: …' and 'PostToolUseFailure:Bash hook additional context: …' (oracle: claude 2.1.358 captures pre-tool-context and post-tool-failure-context)", async () => {
  for (const [scenario, command] of [
    ["pre-tool-context", "cat notes.txt"],
    ["post-tool-failure-context", "ls missing-capture-file"],
  ] as const) {
    const capture = claudeCapture(scenario);
    const rosetta = await replay(capture, () => [bash(command), reply("done")]);
    const [note] = contextTexts(capture);
    assert.ok(note, `${scenario} captured the text the model read`);
    const sent = rosetta.requests[1]?.map((message) => message.text).join("\n") ?? "";
    assert.ok(sent.includes(note), `${scenario}: ${note}`);
  }
});

test("CC-34 CC-68: SessionStart plain stdout reaches the model as the captured 'SessionStart:startup hook success: …' (oracle: claude 2.1.358 capture session-start-plain)", async () => {
  const capture = claudeCapture("session-start-plain");
  const rosetta = await replay(capture, () => [reply("PLANT-START-PLAIN-STDOUT")]);
  const [text] = contextTexts(capture);
  assert.equal(text, "SessionStart:startup hook success: PLANT-START-PLAIN-STDOUT");
  assert.ok(rosetta.systemPrompts.at(-1)?.includes(text), "the system prompt carries the text");
});

test("CC-30: Bash noOutputExpected follows the command, not its output: it is true when every part split at &&, ||, ;, | and & starts with a command Claude Code expects to print nothing, whatever the call printed (oracle: claude 2.1.358 captures bash-quiet, bash-quiet-edges and bash-quiet-operators)", async () => {
  for (const scenario of ["bash-quiet", "bash-quiet-edges", "bash-quiet-operators"]) {
    const capture = claudeCapture(scenario);
    const expected = capturedPayloads(capture, "PostToolUse").map((payload) => [
      (payload.tool_input as { command: string }).command,
      (payload.tool_response as { noOutputExpected: boolean }).noOutputExpected,
    ]);
    const rosetta = await replay(capture, () => [
      ...expected.map(([command]) => bash(String(command))),
      reply("DONE"),
    ]);
    const ours = new Map(
      ofEvent(rosetta.runs, "PostToolUse").map((payload) => [
        (payload.tool_input as { command: string }).command,
        (payload.tool_response as { noOutputExpected: boolean }).noOutputExpected,
      ]),
    );
    const compared = expected.filter(([command]) => ours.has(String(command)));
    assert.ok(compared.length >= expected.length - 2, `${scenario}: most calls succeeded in Pi`);
    for (const [command, flag] of compared)
      assert.equal(ours.get(String(command)), flag, `${scenario}: ${command}`);
  }
});
