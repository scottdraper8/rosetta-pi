import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv, json } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { type HookRun, Recorder } from "../support/recorder.ts";
import { codexSchema, schemaErrors } from "../support/schemas.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
saveTrust(env, env.repo, true);
env.write(join(env.agentDir, "settings.json"), json({ compaction: { keepRecentTokens: 1 } }));
const recorder = new Recorder(join(env.root, "hooks"));

const EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "PreCompact",
  "PostCompact",
  "SessionEnd",
  "PreModelRequest",
  "PostModelRequest",
];
const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse"]);
const scripts = Object.fromEntries(
  EVENTS.map((event) => [event, recorder.script(`codex-${event}`)]),
);
let captured: { event: string; run: HookRun }[] = [];

before(async () => {
  writeCodexUserHooks(
    env,
    Object.fromEntries(
      EVENTS.map((event) => [
        event,
        [
          {
            ...(TOOL_EVENTS.has(event) ? { matcher: "*" } : {}),
            hooks: [{ command: scripts[event]?.command ?? "" }],
          },
        ],
      ]),
    ),
  );
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: "echo hi" }), reply("done"), reply("summary")],
  });
  await session.prompt("say hi");
  await session.session.compact();
  await session.end();
  captured = EVENTS.flatMap((event) =>
    (scripts[event]?.runs() ?? []).map((run) => ({ event, run })),
  );
});

test("CX-17 CX-32 X-27@codex CX-30: every Codex payload rosetta sends validates against Codex's generated input schema for its event (oracle: openai/codex@def35dcf codex-rs/hooks/schema/generated/*.command.input.schema.json)", () => {
  const fired = new Set(captured.map((c) => c.event));
  for (const event of [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "Stop",
    "SessionEnd",
  ]) {
    assert.ok(fired.has(event), `precondition: ${event} fired`);
  }
  for (const { event, run } of captured) {
    assert.ok(run.input, `${event}: stdin is a JSON object`);
    const validate = codexSchema(event, "input");
    assert.ok(validate(run.input), `${event}: ${schemaErrors(validate)}\n${run.raw}`);
  }
});

test("X-27@codex: Codex SessionEnd always reports reason other (oracle: codex-rs/hooks/src/events/session_end.rs:24)", () => {
  const ends = captured.filter((c) => c.event === "SessionEnd");
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.run.input?.reason, "other");
});
