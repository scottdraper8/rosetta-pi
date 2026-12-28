import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createTestEnv } from "../support/env.ts";
import { importSource } from "../support/source.ts";

const env = createTestEnv();
after(() => env.dispose());

const { canonicalModelId } = await importSource<typeof import("../../src/models.ts")>("models.ts");

test("PI-48: the ids Pi's own registry gives one Claude model under anthropic, openrouter, github-copilot and amazon-bedrock share one canonical id (oracle: Pi 1.12.0 model catalog)", async () => {
  const runtime = await ModelRuntime.create({
    authPath: `${env.agentDir}/auth.json`,
    modelsPath: null,
  });
  const has = (provider: string, id: string) => {
    assert.ok(runtime.getModel(provider, id), `precondition: Pi lists ${provider}/${id}`);
    return canonicalModelId(id);
  };
  assert.equal(
    has("openrouter", "anthropic/claude-sonnet-5.6"),
    has("anthropic", "claude-sonnet-5-6"),
  );
  assert.equal(has("github-copilot", "claude-sonnet-5.5"), has("anthropic", "claude-sonnet-5-5"));
  assert.equal(has("amazon-bedrock", "us.anthropic.claude-sonnet-5-5"), "claude-sonnet-5-5");
  assert.equal(
    has("amazon-bedrock", "eu.anthropic.claude-sonnet-4-5-20250929-v1:0"),
    "claude-sonnet-4-5",
  );
  assert.equal(has("amazon-bedrock", "us.anthropic.claude-opus-4-6-v1"), "claude-opus-4-6");
  assert.equal(has("amazon-bedrock", "global.xai.grok-4.7"), has("xai", "grok-4.7"));
  assert.equal(has("openai", "gpt-6.2-sol"), "gpt-6-2-sol");
});

test("PI-48: every Claude model id Pi lists under anthropic, openrouter, github-copilot and amazon-bedrock has the canonical form claude-<family>-<version> (oracle: Pi 1.12.0 model catalog)", async () => {
  const runtime = await ModelRuntime.create({
    authPath: `${env.agentDir}/auth.json`,
    modelsPath: null,
  });
  const providers = ["anthropic", "openrouter", "github-copilot", "amazon-bedrock"];
  const named = /(?:^|[./])claude-(?:opus|sonnet|haiku|fable)-[\d.-]/;
  const ids = providers.flatMap((provider) =>
    runtime.getModels(provider).map((model) => `${provider}/${model.id}`),
  );
  const claude = ids.filter((id) => named.test(id.slice(id.indexOf("/") + 1)));
  assert.ok(claude.length > 40, `precondition: Pi lists Claude models (${claude.length})`);
  const odd = claude.filter(
    (id) =>
      !/^claude-(?:opus|sonnet|haiku|fable)-\d+(?:-\d+)*$/.test(
        canonicalModelId(id.slice(id.indexOf("/") + 1)),
      ),
  );
  assert.deepEqual(odd, []);
});
