import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
const recorder = new Recorder(join(env.root, "hooks"));
const post = recorder.script("claude-post-patch");
const gate = recorder.script("claude-pre-status");
claudeSettings(env, join(env.home, ".claude", "settings.json"), {
  PostToolUse: [{ matcher: "Edit|Write", hooks: [{ command: post.command }] }],
  PreToolUse: [
    { matcher: "Bash", hooks: [{ command: gate.command, statusMessage: "Checking the command" }] },
  ],
});

test("CC-15: a synchronous hook's statusMessage is Pi's working message while it runs, and the default returns after (oracle: Claude hooks docs, Common fields, statusMessage)", async () => {
  const session = await startSession({
    env,
    confirm: true,
    responses: [toolTurn("bash", { command: "true" }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  assert.equal(gate.runs().length, 1, "precondition: the PreToolUse hook ran");
  const at = session.workingMessages.indexOf("Checking the command");
  assert.ok(at >= 0, "the status message was shown");
  assert.equal(session.workingMessages[at + 1], undefined, "then the default came back");
  assert.equal(session.workingMessages.length, at + 2);
});
