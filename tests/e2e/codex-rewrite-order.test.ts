import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { reply, startSession, toolTurn } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

const rewrite = (command: string) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: { command },
    },
  });

test("X-19@codex: of two Codex rewrites, the one from the handler that finished last applies, not the later one in config order (oracle: codex-rs/hooks/src/events/pre_tool_use.rs:162)", async () => {
  const fromSlow = join(env.repo, "from-slow");
  const fromFast = join(env.repo, "from-fast");
  const original = join(env.repo, "original");
  const slow = recorder.script("slow", { sleepSeconds: 1, stdout: rewrite(`touch ${fromSlow}`) });
  const fast = recorder.script("fast", { stdout: rewrite(`touch ${fromFast}`) });
  writeCodexUserHooks(env, {
    PreToolUse: [
      { matcher: "Bash", hooks: [{ command: slow.command }, { command: fast.command }] },
    ],
  });

  const session = await startSession({
    env,
    responses: [toolTurn("bash", { command: `touch ${original}` }), reply("done")],
  });
  await session.prompt("create the file");
  await session.end();

  assert.deepEqual(
    recorder.completionOrder(),
    ["fast", "slow"],
    "precondition: slow finished last",
  );
  assert.equal(existsSync(fromSlow), true, "the last-completed rewrite ran");
  assert.equal(existsSync(fromFast), false);
  assert.equal(existsSync(original), false);
});
