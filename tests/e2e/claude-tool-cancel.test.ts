import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("CC-31: cancelling a running tool fires no Claude PostToolUseFailure hook, and a tool that fails by itself fires it with is_interrupt false (oracle: Claude hooks docs, PostToolUseFailure input, is_interrupt row)", async () => {
  const failure = recorder.script("failure");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    PostToolUseFailure: [{ matcher: "Bash", hooks: [{ command: failure.command }] }],
  });
  let running = () => {};
  const started = new Promise<void>((resolve) => (running = resolve));
  const watcher = (pi: ExtensionAPI) => {
    pi.on("tool_execution_start", (event) => {
      if ((event.args as { command?: string }).command === "sleep 30") running();
    });
  };
  const session = await startSession({
    env,
    extensions: [watcher],
    responses: [
      toolTurn("bash", { command: "exit 3" }),
      reply("it failed"),
      toolTurn("bash", { command: "sleep 30" }),
      reply("unused"),
    ],
  });
  await session.prompt("one");
  const run = session.prompt("two");
  await started;
  await sleep(200);
  await session.session.abort();
  await run;
  await session.end();
  const cancelled = session.observed.toolResults.at(-1);
  assert.equal(cancelled?.isError, true, "precondition: the cancelled tool reported an error");
  assert.match(cancelled?.text ?? "", /abort/i, "precondition: the tool was cancelled");
  const runs = failure.runs();
  assert.equal(runs.length, 1, "only the tool that failed by itself fired the hook");
  assert.equal(runs[0]?.input?.is_interrupt, false);
});
