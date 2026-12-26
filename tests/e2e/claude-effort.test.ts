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

test("CC-27 CC-44: Claude PreToolUse, PostToolUse and Stop hooks get effort.level and CLAUDE_EFFORT from the level the response reports, and neither when it reports none (oracle: Claude hooks docs, Common input fields, effort row; Claude env-vars docs, CLAUDE_EFFORT row)", async () => {
  process.env.CLAUDE_EFFORT = "low";
  const pre = recorder.script("pre");
  const post = recorder.script("post");
  const stop = recorder.script("stop");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: pre.command }] }],
    PostToolUse: [{ matcher: "Bash", hooks: [{ command: post.command }] }],
    Stop: [{ hooks: [{ command: stop.command }] }],
  });
  const session = await startSession({
    env,
    responses: [
      { ...toolTurn("bash", { command: "true" }), providerThinkingLevel: "xhigh" },
      { ...reply("done"), providerThinkingLevel: "xhigh" },
      toolTurn("bash", { command: "true" }),
      reply("done again"),
    ],
  });
  await session.prompt("one");
  await session.prompt("two");
  await session.end();
  delete process.env.CLAUDE_EFFORT;
  const runs = { pre: pre.runs(), post: post.runs(), stop: stop.runs() };
  for (const [name, list] of Object.entries(runs)) {
    assert.equal(list.length, 2, `precondition: the ${name} hook ran for both prompts`);
    const [first, second] = list;
    assert.deepEqual(first?.input?.effort, { level: "xhigh" }, `${name} effort`);
    assert.equal(first?.env.CLAUDE_EFFORT, "xhigh", `${name} CLAUDE_EFFORT`);
    assert.ok(second?.input, `precondition: the second ${name} run had JSON input`);
    assert.equal("effort" in second.input, false, `${name} without a reported level`);
    assert.equal(second.env.CLAUDE_EFFORT, undefined, `${name} CLAUDE_EFFORT not inherited`);
  }
});
