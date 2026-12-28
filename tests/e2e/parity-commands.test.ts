import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());

const open = () =>
  startSession({
    env,
    confirm: true,
    fauxModels: [{ id: "faux-1", reasoning: true }],
    responses: [reply("first reply")],
  });

test("/exit asks Pi to shut down", async () => {
  const started = await open();
  await started.prompt("/exit");
  assert.deepEqual(started.sessionActions, ["shutdown"]);
  await started.end();
});

test("/clear and /reset each start a fresh session", async () => {
  const started = await open();
  await started.prompt("/clear");
  await started.prompt("/reset");
  assert.deepEqual(started.sessionActions, ["new", "new"]);
  assert.equal(started.faux.state.callCount, 0);
  await started.end();
});

test("/rename names the session and shows the name without an argument", async () => {
  const started = await open();
  await started.prompt("/rename");
  await started.prompt("/rename release notes");
  await started.prompt("/rename");
  assert.equal(started.session.sessionManager.getSessionName(), "release notes");
  assert.deepEqual(started.notifications, [
    "Usage: /rename <name>",
    "Session renamed to release notes",
    "Session name: release notes. Usage: /rename <name>",
  ]);
  await started.end();
});

test("/branch copies the conversation at its latest entry", async () => {
  const started = await open();
  await started.prompt("/branch");
  assert.deepEqual(started.notifications, ["Nothing to branch yet"]);
  await started.prompt("hello");
  const leaf = started.session.sessionManager.getLeafId();
  await started.prompt("/branch");
  assert.deepEqual(started.sessionActions, [`fork ${leaf} at`]);
  await started.end();
});

test("/effort sets the thinking level, maps none to off and reports the level", async () => {
  const started = await open();
  await started.prompt("/effort high");
  assert.equal(started.session.thinkingLevel, "high");
  await started.prompt("/effort none");
  assert.equal(started.session.thinkingLevel, "off");
  await started.prompt("/effort auto");
  await started.prompt("/effort");
  assert.equal(started.session.thinkingLevel, "off");
  const usage = "Usage: /effort <off|minimal|low|medium|high|xhigh|max|none>";
  assert.deepEqual(started.notifications, [
    "Thinking level: high",
    "Thinking level: off",
    `Unknown level auto. ${usage}`,
    `Thinking level: off. ${usage}`,
  ]);
  await started.end();
});
