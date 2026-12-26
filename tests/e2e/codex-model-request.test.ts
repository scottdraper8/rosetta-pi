import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { type HookRun, Recorder } from "../support/recorder.ts";
import { codexSchema, schemaErrors } from "../support/schemas.ts";
import { fauxAssistantMessage, startSession } from "../support/session.ts";

const env = createTestEnv();
after(() => env.dispose());
saveTrust(env, env.repo, true);
const recorder = new Recorder(join(env.root, "hooks"));
const post = recorder.script("codex-PostModelRequest");

interface PiTurn {
  usage: Record<string, number>;
  responseId: string | undefined;
  errorMessage: string | undefined;
}
const turns: PiTurn[] = [];
let runs: HookRun[] = [];

const observeTurns: ExtensionFactory = (pi) => {
  pi.on("turn_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    turns.push({
      usage: { ...message.usage, cost: 0 } as unknown as Record<string, number>,
      responseId: message.responseId,
      errorMessage: message.errorMessage,
    });
  });
};

before(async () => {
  writeCodexUserHooks(env, { PostModelRequest: [{ hooks: [{ command: post.command }] }] });
  const session = await startSession({
    env,
    extensions: [observeTurns],
    responses: [
      fauxAssistantMessage("done", { responseId: "resp_completed" }),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "invalid model id" }),
    ],
  });
  await session.prompt("first");
  await session.prompt("second");
  await session.end();
  runs = post.runs();
});

test("CX-32 CX-17: a completed PostModelRequest carries the response id and Codex's TokenUsage, whose input_tokens include cached and cache-write tokens that Pi's input excludes (oracle: codex-rs/hooks/src/events/model_request.rs:64-71 completed; protocol/src/protocol.rs:2657-2670 TokenUsage; codex-api/src/sse/responses.rs:139-153; pi-ai dist/api/openai-responses-shared.js:524-525)", () => {
  assert.equal(runs.length, 2, "precondition: PostModelRequest ran for both turns");
  assert.equal(turns.length, 2, "precondition: Pi reported both turns");
  const [turn] = turns;
  const usage = turn?.usage ?? {};
  assert.equal(turn?.responseId, "resp_completed", "precondition: Pi kept the response id");
  assert.ok(
    (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) > 0,
    "precondition: Pi reports cache tokens, so the input sum is exercised",
  );
  const input = runs[0]?.input;
  assert.equal(input?.status, "completed");
  assert.equal(input?.error, null);
  assert.equal(input?.response_id, "resp_completed");
  assert.deepEqual(input?.token_usage, {
    input_tokens: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
    cached_input_tokens: usage.cacheRead,
    cache_write_input_tokens: usage.cacheWrite,
    output_tokens: usage.output,
    reasoning_output_tokens: usage.reasoning ?? 0,
    total_tokens: usage.totalTokens,
  });
  const validate = codexSchema("PostModelRequest", "input");
  assert.ok(validate(input), `${schemaErrors(validate)}\n${runs[0]?.raw}`);
});

test("CX-32: a failed PostModelRequest carries the error text, with token_usage and response_id null (oracle: codex-rs/hooks/src/events/model_request.rs:73-91 failed)", () => {
  assert.equal(turns[1]?.errorMessage, "invalid model id", "precondition: Pi reported the error");
  const input = runs[1]?.input;
  assert.equal(input?.status, "failed");
  assert.equal(input?.error, "invalid model id");
  assert.equal(input?.token_usage, null);
  assert.equal(input?.response_id, null);
  const validate = codexSchema("PostModelRequest", "input");
  assert.ok(validate(input), `${schemaErrors(validate)}\n${runs[1]?.raw}`);
});
