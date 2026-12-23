import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { EventData, Harness, HookHandler } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  handlersByCommand,
  loadHarness,
} from "../support/harness.ts";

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
});
