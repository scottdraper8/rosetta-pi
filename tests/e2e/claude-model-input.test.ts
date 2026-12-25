import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("CC-28: a Claude PreToolUse hook in a Pi session receives the session model's id and context window (oracle: Claude hooks docs, Common input fields, model and context_window rows)", async () => {
  const hook = recorder.script("pre");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: hook.command }] }],
  });
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: "true" }), reply("done")],
  });
  const model = session.session.model;
  assert.ok(model, "precondition: the session has a model");
  await session.prompt("go");
  await session.end();
  const [run] = hook.runs();
  assert.ok(run?.input, "precondition: the hook ran with JSON input");
  assert.equal(run.input.model, model.id);
  assert.deepEqual(run.input.context_window, { context_window_size: model.contextWindow });
});
