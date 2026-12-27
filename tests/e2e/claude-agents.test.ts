import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { startSession } from "../support/session.ts";
import { subagenturaDouble, subagenturaStore } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
for (const name of [
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  "CLAUDE_CODE_EFFORT_LEVEL",
  "CLAUDE_CODE_SUBAGENT_EFFORT",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
])
  delete process.env[name];

test("CC-60 CC-62 CC-63 CC-64: a Claude project agent waits for Rosetta's trust decision, then reaches pi-subagentura with its body as prompt, Pi tools, the model its alias selects and its effort as thinking level (oracle: Claude sub-agents docs, Choose the subagent scope, Restrict which tools a subagent can use; model-config docs, Model aliases; reason: README Project trust)", async () => {
  const repo = env.makeRepo("claude-agents");
  env.write(
    join(repo, ".claude", "agents", "review", "reviewer.md"),
    "---\nname: reviewer\ndescription: Reviews a change\ntools: Read, Grep, Glob\nmodel: sonnet\neffort: high\n---\nReport defects with file and line numbers.\n",
  );
  const run = async () => {
    const store = subagenturaStore();
    const session = await startSession({ env, cwd: repo, extensions: [subagenturaDouble(store)] });
    await session.end();
    return store;
  };
  saveTrust(env, repo, false);
  const untrusted = await run();
  assert.ok(
    untrusted.requests.every((request) => request.name !== "reviewer"),
    "an untrusted project's agent is not registered",
  );
  saveTrust(env, repo, true);
  const trusted = await run();
  const request = trusted.requests.find((item) => item.name === "reviewer");
  assert.ok(request, "control: the same agent registers once the project is trusted");
  assert.deepEqual(request.definition, {
    description: "Reviews a change",
    systemPrompt: "Report defects with file and line numbers.",
    tools: ["read", "grep", "find"],
    model: "anthropic/claude-sonnet-5-6",
    thinkingLevel: "high",
  });
});
