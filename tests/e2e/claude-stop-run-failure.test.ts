import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { fauxAssistantMessage, reply, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

const router = (pi: ExtensionAPI) => {
  pi.registerVirtualModel({
    provider: "rosetta-test-router",
    id: "auto",
    name: "Auto",
    route() {
      throw new Error("no route for this request");
    },
  });
};

test("X-25@claude: a turn that a Pi virtual model's routing failure ends fires neither Stop nor StopFailure, while a failed model request fires StopFailure (oracle: Claude hooks docs, Stop and StopFailure: API errors fire StopFailure instead of Stop)", async () => {
  const stop = recorder.script("stop");
  const failure = recorder.script("failure");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    Stop: [{ hooks: [{ command: stop.command }] }],
    StopFailure: [{ hooks: [{ command: failure.command }] }],
  });
  const session = await startSession({
    env,
    extensions: [router],
    responses: [
      reply("first answer"),
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage:
          '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      }),
    ],
  });
  await session.prompt("one");
  await session.prompt("two");
  assert.equal(stop.runs().length, 1, "control: Stop ran for the completed turn");
  assert.equal(failure.runs().length, 1, "control: StopFailure ran for the failed request");
  const virtual = session.session.modelRuntime.getModel("rosetta-test-router", "auto");
  assert.ok(virtual, "precondition: the virtual model is registered");
  await session.session.setModel(virtual);
  await session.prompt("three");
  const last = session.session.messages.at(-1) as { stopReason?: string; errorMessage?: string };
  assert.equal(last?.stopReason, "error", "precondition: the routing failure ended the run");
  assert.match(last?.errorMessage ?? "", /no route/, "precondition: the run ended by the router");
  await session.end();
  assert.equal(stop.runs().length, 1);
  assert.equal(failure.runs().length, 1);
});
