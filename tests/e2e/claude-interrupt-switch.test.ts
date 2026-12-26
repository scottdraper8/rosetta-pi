import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { Recorder } from "../support/recorder.ts";
import { fauxAssistantMessage, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));

const slowShutdown = (pi: ExtensionAPI) => {
  pi.on("session_shutdown", async () => {
    await sleep(100);
  });
};

function untilAborted(started: () => void): FauxResponseStep {
  return (_context, options) =>
    new Promise((resolve) => {
      started();
      options?.signal?.addEventListener("abort", () =>
        resolve(fauxAssistantMessage("", { stopReason: "aborted" })),
      );
    });
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await sleep(20);
}

test("X-25@claude: an abort that Pi's session switch makes before session_shutdown fires no Interrupt, even when an earlier extension's session_shutdown handler waits on a timer, while a plain abort does (oracle: Claude hooks docs, Interrupt: the hook doesn't run while Claude Code is exiting; Pi agent-session-runtime.js newSession and teardownCurrent order)", async () => {
  const interrupt = recorder.script("interrupt");
  claudeSettings(env, join(env.home, ".claude", "settings.json"), {
    Interrupt: [{ hooks: [{ command: interrupt.command }] }],
  });
  let inFlight = () => {};
  const flight = () => new Promise<void>((resolve) => (inFlight = resolve));
  const session = await startSession({
    env,
    extensions: [slowShutdown],
    responses: [untilAborted(() => inFlight()), untilAborted(() => inFlight())],
  });
  const pi = session.session;

  let started = flight();
  let run = session.prompt("one");
  await started;
  await pi.abort();
  await run;
  await waitFor(() => interrupt.runs().length > 0);
  assert.equal(interrupt.runs().length, 1, "control: a plain abort fires Interrupt");

  started = flight();
  run = session.prompt("two");
  await started;
  await pi.extensionRunner.emit({ type: "session_before_switch", reason: "new" });
  await pi.abort();
  await run;
  await pi.extensionRunner.emit({ type: "session_shutdown", reason: "new" });
  pi.dispose();
  assert.equal(interrupt.runs().length, 1);
});
