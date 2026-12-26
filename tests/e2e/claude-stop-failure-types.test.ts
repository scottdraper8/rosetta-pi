import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv, json } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { fauxAssistantMessage, reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
env.write(join(env.agentDir, "settings.json"), json({ retry: { enabled: false } }));
const recorder = new Recorder(join(env.root, "hooks"));

const failed = (errorMessage: string) =>
  fauxAssistantMessage("", { stopReason: "error", errorMessage });

test("X-30@claude CC-54: Claude StopFailure gets the error type from the provider's status and error body, and a reply cut off at the output limit fires StopFailure max_output_tokens instead of Stop (oracle: Claude hooks docs, StopFailure input, error row with its 529 sentence, and the StopFailure matcher values)", async () => {
  const failure = recorder.script("failure");
  const stop = recorder.script("stop");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    StopFailure: [{ hooks: [{ command: failure.command }] }],
    Stop: [{ hooks: [{ command: stop.command }] }],
  });
  const cases: Array<[string, ReturnType<typeof reply>]> = [
    [
      "rate_limit",
      failed('429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}'),
    ],
    [
      "server_error",
      failed('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'),
    ],
    ["server_error", failed("529 status code (no body)")],
    ["unknown", failed('403 {"type":"error","error":{"type":"permission_error","message":"no"}}')],
    ["unknown", failed("the proxy saw 529 while connecting")],
    ["max_output_tokens", fauxAssistantMessage("cut off mid", { stopReason: "length" })],
  ];
  const session = await startSession({
    env,
    responses: [...cases.map(([, response]) => response), reply("finished")],
  });
  for (const [index] of cases.entries()) await session.prompt(`prompt ${index}`);
  await session.prompt("last");
  await session.end();
  assert.equal(stop.runs().length, 1, "control: Stop ran for the reply that finished");
  assert.deepEqual(
    failure.runs().map((run) => run.input?.error),
    cases.map(([type]) => type),
  );
});
