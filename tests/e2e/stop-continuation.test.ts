import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { createTestEnv, json } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));
const claudeFile = join(env.home, ".claude", "settings.json");
const antigravityFile = join(env.home, ".gemini", "config", "hooks.json");

afterEach(() => {
  rmSync(claudeFile, { force: true });
  rmSync(antigravityFile, { force: true });
  delete process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP;
});

const texts = (count: number) => Array.from({ length: count }, (_, i) => reply(`answer ${i}`));

async function run(responses: ReturnType<typeof reply>[]) {
  const session = await startSession({ env, responses });
  await session.prompt("work");
  await session.end();
  return session;
}

test("CC-40 X-29@claude: a Claude Stop hook exiting 2 continues the run until CLAUDE_CODE_STOP_HOOK_BLOCK_CAP is reached (oracle: Claude hooks docs, Stop input)", async () => {
  process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = "2";
  const stop = recorder.script("claude-stop-exit2", { exit: 2, stderr: "keep going" });
  claudeSettings(env, claudeFile, { Stop: [{ hooks: [{ command: stop.command }] }] });
  const session = await run(texts(12));
  assert.equal(session.faux.state.callCount, 3, "the first answer plus two continuations");
  assert.ok(
    session.observed.requests[1]?.some((message) => message.text.includes("keep going")),
    "the continuation carried the stderr reason",
  );
});

test("CC-40 X-29@claude: the consecutive-continuation count resets when the model calls a tool (oracle: Claude hooks docs, Stop input)", async () => {
  process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = "2";
  const stop = recorder.script("claude-stop-reset", { exit: 2, stderr: "keep going" });
  claudeSettings(env, claudeFile, { Stop: [{ hooks: [{ command: stop.command }] }] });
  const session = await run([reply("first"), toolTurn("bash", { command: "true" }), ...texts(12)]);
  assert.equal(
    session.faux.state.callCount,
    5,
    "one continuation, a tool call that resets the count, then two more continuations",
  );
});

test("CC-51 CC-40: Claude Stop additionalContext without a block continues the run and delivers the text (oracle: Claude hooks docs, Stop decision control)", async () => {
  process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP = "1";
  const stop = recorder.script("claude-stop-context", {
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: "Stop", additionalContext: "run the tests" },
    }),
  });
  claudeSettings(env, claudeFile, { Stop: [{ hooks: [{ command: stop.command }] }] });
  const session = await run(texts(12));
  assert.equal(session.faux.state.callCount, 2);
  assert.ok(
    session.observed.requests[1]?.some((message) => message.text.includes("run the tests")),
  );
});

test("X-29@antigravity AG-32: an Antigravity Stop hook returning continue is capped at 10 consecutive continuations (oracle: agy 1.6.4 changelog, stop-hook continuation limit default 10)", async () => {
  const stop = recorder.script("antigravity-stop", {
    stdout: JSON.stringify({ decision: "continue", reason: "not done yet" }),
  });
  env.write(
    antigravityFile,
    json({ loop: { Stop: [{ type: "command", command: stop.command }] } }),
  );
  const session = await run(texts(20));
  assert.equal(session.faux.state.callCount, 11, "the first answer plus ten continuations");
});

test("AG-32: an Antigravity Stop hook's continue decision continues the run with its reason (oracle: Antigravity hooks docs, Stop)", async () => {
  const stop = recorder.script("antigravity-stop-reason", {
    stdout: JSON.stringify({ decision: "continue", reason: "Not done yet" }),
  });
  env.write(
    antigravityFile,
    json({ loop: { Stop: [{ type: "command", command: stop.command }] } }),
  );
  const session = await run(texts(20));
  assert.ok(
    session.observed.requests[1]?.some((message) => message.text.includes("Not done yet")),
    "the continuation carried the reason",
  );
});

for (const decision of ["stop", "block", "halt"]) {
  test(`AG-32: an Antigravity Stop hook's ${decision} decision lets the run end (oracle: Antigravity hooks docs, Stop: any value other than continue allows the stop)`, async () => {
    const stop = recorder.script(`antigravity-stop-${decision}`, {
      stdout: JSON.stringify({ decision, reason: "x" }),
    });
    env.write(
      antigravityFile,
      json({ loop: { Stop: [{ type: "command", command: stop.command }] } }),
    );
    const session = await run(texts(20));
    assert.equal(session.faux.state.callCount, 1);
  });
}

test("AG-51 X-29@antigravity: an Antigravity PostInvocation hook's force_continue continues a run that would end, up to 10 consecutive continuations, and does nothing after a tool call (oracle: Antigravity hooks docs, PostInvocation terminationBehavior)", async () => {
  const post = recorder.script("antigravity-post-force", {
    stdout: JSON.stringify({ terminationBehavior: "force_continue" }),
  });
  env.write(
    antigravityFile,
    json({ loop: { PostInvocation: [{ type: "command", command: post.command }] } }),
  );
  const session = await run([toolTurn("bash", { command: "true" }), ...texts(20)]);
  assert.equal(
    session.faux.state.callCount,
    12,
    "the tool turn, the answer, then ten forced continuations",
  );
});

test("AG-51: an Antigravity PreInvocation hook's force_continue is not a PostInvocation behavior and changes nothing (oracle: Antigravity hooks docs, PreInvocation terminationBehavior)", async () => {
  const pre = recorder.script("antigravity-pre-force", {
    stdout: JSON.stringify({ terminationBehavior: "force_continue" }),
  });
  env.write(
    antigravityFile,
    json({ loop: { PreInvocation: [{ type: "command", command: pre.command }] } }),
  );
  const session = await run(texts(20));
  assert.equal(session.faux.state.callCount, 1);
});
