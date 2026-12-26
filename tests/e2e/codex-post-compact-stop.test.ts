import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv, json } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { type HookScript, Recorder } from "../support/recorder.ts";
import { fauxAssistantMessage, reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
saveTrust(env, env.repo, true);
env.write(join(env.agentDir, "settings.json"), json({ compaction: { keepRecentTokens: 1 } }));
const recorder = new Recorder(join(env.root, "hooks"));

const OVERFLOW = "prompt is too long: 300000 tokens > 200000 maximum";

async function overflowRun(hook: HookScript): Promise<{ pending: number; triggers: unknown[] }> {
  writeCodexUserHooks(env, { PostCompact: [{ hooks: [{ command: hook.command }] }] });
  const session = await startSession({
    env,
    responses: [
      reply("first"),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW }),
      reply("history summary"),
      reply("turn prefix summary"),
      reply("retried"),
    ],
  });
  await session.prompt("one");
  await session.prompt("two");
  const pending = session.faux.getPendingResponseCount();
  await session.end();
  return { pending, triggers: hook.runs().map((run) => run.input?.trigger) };
}

test("CX-30: a PostCompact hook that returns continue:false aborts the turn, so the overflowed request is not retried after compaction (oracle: codex-rs/hooks/src/events/compact.rs:292-294; core/src/compact.rs:217-229 PostCompactHookOutcome::Stopped returns TurnAborted)", async () => {
  const quiet = await overflowRun(recorder.script("codex-post-compact-quiet"));
  assert.deepEqual(quiet.triggers, ["auto"], "precondition: overflow compaction ran PostCompact");
  assert.equal(quiet.pending, 0, "control: without a stop, Pi retries after compaction");
  const stopping = await overflowRun(
    recorder.script("codex-post-compact-stop", {
      stdout: JSON.stringify({ continue: false, stopReason: "stop after compaction" }),
    }),
  );
  assert.deepEqual(stopping.triggers, ["auto"], "precondition: the stopping hook ran");
  assert.equal(stopping.pending, 1, "the retry response was never requested");
});
