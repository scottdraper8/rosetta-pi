import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("X-21@claude: an async Claude PostToolUse hook's systemMessage reaches the model on the next turn, as its additionalContext does (oracle: Claude hooks docs, How async hooks execute: Claude Code delivers the additionalContext and systemMessage fields to Claude on the next conversation turn)", async () => {
  const hook = recorder.script("async-post", {
    stdout: JSON.stringify({
      systemMessage: "async-system-message-marker",
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "async-additional-context-marker",
      },
    }),
  });
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PostToolUse: [{ matcher: "Bash", hooks: [{ command: hook.command, async: true }] }],
  });
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: "true" }), reply("done"), reply("next")],
  });
  await session.prompt("go");
  const delivered = () =>
    JSON.stringify(session.session.sessionManager.getBranch()).includes(
      "async-additional-context-marker",
    );
  for (let waited = 0; !delivered() && waited < 10_000; waited += 50) await delay(50);
  assert.ok(delivered(), "control: the async hook's additionalContext was delivered");
  await session.prompt("again");
  await session.end();
  assert.equal(hook.runs().length, 1, "precondition: the async hook ran once");
  const request = session.observed.requests.at(-1) ?? [];
  const text = request.map((message) => message.text).join("\n");
  assert.ok(
    text.includes("async-additional-context-marker"),
    "control: additionalContext reached the model",
  );
  assert.ok(text.includes("async-system-message-marker"), "systemMessage reached the model");
});
