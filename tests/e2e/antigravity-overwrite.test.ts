import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv, json } from "../support/env.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolResultTexts, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
const recorder = new Recorder(join(env.root, "hooks"));

test("AG-30: an overwrite runs the merged arguments and the tool result starts with agy's notice naming the changed keys in sorted order, then a blank line, then the output (oracle: agy 1.6.4 core.preToolHookNotices format %s Changed: %s. with sort.Strings, and completeWithOptions %s\\n\\n%s)", async () => {
  const pre = recorder.script("overwrite", {
    stdout: JSON.stringify({
      decision: "allow",
      overwrite: { WaitMsBeforeAsync: 5, CommandLine: "printf rewritten" },
    }),
  });
  const post = recorder.script("post");
  env.write(
    join(env.home, ".gemini", "config", "hooks.json"),
    json({
      rewrite: {
        PreToolUse: [
          { matcher: "run_command", hooks: [{ type: "command", command: pre.command }] },
        ],
        PostToolUse: [
          { matcher: "run_command", hooks: [{ type: "command", command: post.command }] },
        ],
      },
    }),
  );
  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: "printf original" }), reply("done")],
  });
  await session.prompt("run it");
  await session.end();

  assert.equal(pre.runs().length, 1, "precondition: the PreToolUse hook ran");
  const postInput = post.runs()[0]?.input;
  assert.equal(
    postInput?.result,
    "rewritten",
    "the merged command ran, and PostToolUse saw the output without the notice",
  );
  assert.deepEqual(toolResultTexts(session.observed), [
    "A pre-tool hook changed the arguments of this tool call before it ran. Changed: CommandLine, WaitMsBeforeAsync.\n\nrewritten",
  ]);
});
