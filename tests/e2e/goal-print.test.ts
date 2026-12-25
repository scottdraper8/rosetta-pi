import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());

const texts = (requests: { role: string; text: string }[][]) =>
  requests.map((messages) => messages.map((message) => message.text).join("\n"));

test('PI-36 PI-34: in print mode, /goal set without an objective runs the turn that chooses the goal before the command returns (oracle: Pi print-mode.js reads the transcript once prompt() returns; Claude /goal docs, claude -p "/goal ..." runs the loop in one invocation)', async () => {
  const session = await startSession({
    env,
    mode: "print",
    responses: [
      toolTurn("goal", { action: "set", objective: "ship the release notes" }),
      toolTurn("goal", { action: "complete", reason: "notes written" }),
      reply("done"),
    ],
  });
  await session.prompt("/goal set");
  const sent = texts(session.observed.requests);
  await session.end();
  assert.ok(sent.length >= 2, "the requested turn ran before the command returned");
  assert.match(sent[0] ?? "", /Choose the single goal/);
  assert.match(sent.at(-1) ?? "", /ship the release notes/);
});

test("PI-36: in print mode, /goal set <objective> runs the goal's first turn before the command returns (oracle: Pi print-mode.js and agent-session.js sendCustomMessage)", async () => {
  const session = await startSession({
    env,
    mode: "print",
    responses: [toolTurn("goal", { action: "complete", reason: "already true" }), reply("done")],
  });
  await session.prompt("/goal set the build passes");
  const sent = texts(session.observed.requests);
  await session.end();
  assert.ok(sent.length >= 1, "the goal's turn ran before the command returned");
  assert.match(sent[0] ?? "", /Goal set: the build passes/);
});
