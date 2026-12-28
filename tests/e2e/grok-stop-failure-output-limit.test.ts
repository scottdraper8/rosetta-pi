import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, grokHookFile, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { fauxAssistantMessage, reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

test("GK-19 X-30@grok: a reply cut off at the output limit fires a Grok StopFailure whose error and matcher value are max_output_tokens, instead of Stop (oracle: Grok 2.0.30 user guide, Key Fields, 'the error type on `StopFailure` (`rate_limit`, `authentication_failed`, `invalid_request`, `server_error`, `max_output_tokens`, or `unknown`)')", async () => {
  const failure = recorder.script("failure");
  const limited = recorder.script("limited");
  const stop = recorder.script("stop");
  grokHookFile(env, "output-limit", {
    StopFailure: [
      { hooks: [{ command: failure.command }] },
      { matcher: "max_output_tokens", hooks: [{ command: limited.command }] },
    ],
    Stop: [{ hooks: [{ command: stop.command }] }],
  });
  const session = await startSession({
    env,
    responses: [fauxAssistantMessage("cut off mid", { stopReason: "length" }), reply("done")],
  });
  await session.prompt("long answer");
  await session.prompt("short answer");
  await session.end();
  const stops = stop.runs().filter((run) => run.input?.reason === "end_turn");
  assert.equal(stops.length, 1, "control: Stop ran for the reply that finished");
  assert.deepEqual(
    failure.runs().map((run) => run.input?.error),
    ["max_output_tokens"],
  );
  assert.equal(limited.runs().length, 1, "the max_output_tokens matcher selected the hook");
});
