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

test("X-23@claude: a Claude PreToolUse hook added to settings between two tool calls of one prompt runs for the second call (oracle: Claude hooks docs, Disable or remove hooks: edits are picked up by the file watcher)", async () => {
  const first = recorder.script("first");
  const added = recorder.script("added");
  const settings = join(env.home, ".claude", "settings.json");
  claudeSettings(env, settings, {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: first.command }] }],
  });
  const session = await startSession({
    env,
    responses: [
      toolTurn("bash", { command: "echo one" }),
      () => {
        claudeSettings(env, settings, {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ command: first.command }] },
            { matcher: "Bash", hooks: [{ command: added.command }] },
          ],
        });
        return toolTurn("bash", { command: "echo two" });
      },
      reply("done"),
    ],
  });
  await session.prompt("go");
  await session.end();
  const commands = (runs: ReturnType<typeof first.runs>) =>
    runs.map((run) => (run.input?.tool_input as { command?: string } | undefined)?.command);
  assert.deepEqual(
    commands(first.runs()),
    ["echo one", "echo two"],
    "control: the hook present at startup ran for both calls",
  );
  assert.deepEqual(commands(added.runs()), ["echo two"]);
});
