import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnownModel } from "../../src/agents.ts";
import { importSource } from "../support/source.ts";

const { resolveAgentModel } = await importSource<typeof import("../../src/agents.ts")>("agents.ts");

const model = { provider: "openai", ids: ["gpt-6.2-sol"], written: "gpt-6.2-sol" };

test("PI-46: a provider Pi has credentials for is preferred, so a model Pi knows under two providers resolves to the one the user can call (reason: pi-subagentura launches the exact provider/id, and a provider without credentials fails at launch)", () => {
  const known: KnownModel[] = [
    { provider: "openai", id: "gpt-6.2-sol", available: false },
    { provider: "openai-codex", id: "gpt-6.2-sol", available: true },
  ];
  assert.deepEqual(resolveAgentModel(model, known), { value: "openai-codex/gpt-6.2-sol" });
  assert.deepEqual(
    resolveAgentModel(
      model,
      known.map((item) => ({ ...item, available: true })),
    ),
    { value: "openai/gpt-6.2-sol" },
  );
  assert.deepEqual(
    resolveAgentModel(
      model,
      known.map((item) => ({ ...item, available: false })),
    ),
    { value: "openai/gpt-6.2-sol" },
  );
});
