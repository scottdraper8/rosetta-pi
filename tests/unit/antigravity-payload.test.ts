import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { EventData, Harness, HookHandler } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  handlersByCommand,
  loadHarness,
} from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

/** Proto fields marked internal, which user hooks.json payloads never carry (AG-41). */
const INTERNAL = [
  "modelOutput",
  "modelThinking",
  "finalModelOutput",
  "executionId",
  "isBattleMode",
  "agentName",
  "parentConversationId",
  "callerContext",
  "trajectorySource",
  "lastResponseModel",
];

describe("Antigravity hook payloads", () => {
  const env = createTestEnv();
  after(() => env.dispose());
  let antigravity: Harness;
  let handlers: Map<string, HookHandler>;

  before(async () => {
    antigravity = await loadHarness("antigravity");
    env.write(
      join(env.home, ".gemini", "config", "hooks.json"),
      json({
        payload: {
          Stop: [{ type: "command", command: "/bin/true stop" }],
          PreInvocation: [{ type: "command", command: "/bin/true pre" }],
          PostInvocation: [{ type: "command", command: "/bin/true post" }],
        },
      }),
    );
    handlers = handlersByCommand(antigravity, discoveryContext(env));
  });

  function payload(command: string, event: string, data: EventData): Record<string, unknown> {
    const handler = handlers.get(command);
    assert.ok(handler, `precondition: ${event} handler discovered`);
    return antigravity.hooks.payload(handler, binding(antigravity, event), data, undefined);
  }

  const first = { index: 0, id: "turn-0" };
  const stopData = () =>
    eventData(env, {
      moment: "settle",
      turn: first,
      settle: { outcome: "completed", lastAssistantText: "done", error: undefined },
      stop: { active: false, count: 0 },
    });

  test("AG-26: zero values are emitted: Stop executionNum 0 and continuationActive false (oracle: agy 1.6.1 protojson EmitUnpopulated; Antigravity hooks docs, Stop example)", () => {
    const stop = payload("/bin/true stop", "Stop", stopData());
    assert.equal(stop.executionNum, 0);
    assert.equal(stop.continuationActive, false);
  });

  test("AG-26: PreInvocation carries invocationNum 0 on the first invocation (oracle: agy 1.6.1 protojson EmitUnpopulated; Antigravity hooks docs, PreInvocation)", () => {
    const pre = payload(
      "/bin/true pre",
      "PreInvocation",
      eventData(env, { moment: "turn_start", turn: first }),
    );
    assert.equal(pre.invocationNum, 0);
  });

  test("AG-41: no payload carries a proto field marked internal (oracle: agy 1.6.1 marshalHookArgs, GetInternalFieldsJSONNames; hooks.proto internal option)", () => {
    const payloads = [
      payload("/bin/true stop", "Stop", stopData()),
      payload(
        "/bin/true pre",
        "PreInvocation",
        eventData(env, { moment: "turn_start", turn: first }),
      ),
      payload(
        "/bin/true post",
        "PostInvocation",
        eventData(env, {
          moment: "turn_end",
          turn: first,
          turnEnd: { outcome: "completed", lastAssistantText: "done" },
        }),
      ),
    ];
    for (const p of payloads) {
      for (const field of INTERNAL)
        assert.equal(field in p, false, `${p.hookEventName} has ${field}`);
    }
  });

  test("AG-50 AG-22: artifactDirectoryPath names one existing folder per conversation, private to the user, so a shared temp directory cannot plant it (oracle: Antigravity hooks docs, Common input fields; agy 1.6.1 brain/<conversationId>)", () => {
    const of = (sessionId: string) => {
      const data = stopData();
      return payload("/bin/true stop", "Stop", {
        ...data,
        session: { ...data.session, id: sessionId },
      }).artifactDirectoryPath as string;
    };
    const dir = of("session-a");
    assert.equal(of("session-a"), dir, "one folder per conversation");
    assert.notEqual(of("session-b"), dir, "conversations do not share a folder");
    const stat = lstatSync(dir);
    assert.ok(stat.isDirectory(), "the folder exists and is not a link");
    assert.equal(stat.mode & 0o777, 0o700, "only the user can enter it");
    assert.equal(stat.uid, process.getuid?.());
  });

  test("AG-50: the stand-in artifact folder does not outlive the Pi process (reason: rosetta creates it under the shared temp directory, which Antigravity does not use)", () => {
    const harnessModule = pathToFileURL(join(repoRoot, "tests", "support", "harness.ts")).href;
    const script = `
      const { loadHarness } = await import(${JSON.stringify(harnessModule)});
      const harness = await loadHarness("antigravity");
      const binding = harness.hooks.bindings.find((b) => b.nativeEvent === "SessionStart");
      const session = { id: "exit-check", file: undefined, cwd: process.cwd(), launchCwd: process.cwd(), startReason: "startup", mode: "print", hasUI: false };
      const data = { moment: "session_start", session, model: undefined, contextWindow: undefined, prompt: undefined, turn: undefined };
      const out = harness.hooks.payload({ nativeEvent: "SessionStart" }, binding, data, undefined);
      console.log(out.artifactDirectoryPath);
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
    });
    assert.equal(run.status, 0, run.stderr);
    const dir = run.stdout.trim();
    assert.ok(dir.length > 0, "precondition: the child created a folder");
    assert.equal(existsSync(dir), false, `${dir} was left behind`);
  });
});
