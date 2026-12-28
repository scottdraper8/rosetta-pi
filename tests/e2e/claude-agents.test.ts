import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { launchAgent } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
for (const name of Object.keys(process.env))
  if (name.startsWith("CLAUDE_CODE_") || name.startsWith("ANTHROPIC_DEFAULT_"))
    delete process.env[name];

test("CC-60 CC-62 CC-64: a Claude project agent waits for Rosetta's trust decision, then pi-subagentura runs it on its body as prompt, with Pi's tools for its tools and its effort as thinking level (oracle: Claude sub-agents docs, Choose the subagent scope, Restrict which tools a subagent can use; reason: rosetta-debug reference, Project trust)", async () => {
  const repo = env.makeRepo("claude-agents");
  env.write(
    join(repo, ".claude", "agents", "review", "reviewer.md"),
    "---\nname: reviewer\ndescription: Reviews a change\ntools: Read, Grep, Glob\nmodel: faux-1\neffort: high\n---\nReport defects with file and line numbers.\n",
  );
  saveTrust(env, repo, false);
  const untrusted = await launchAgent(env, repo, "reviewer");
  assert.ok(!untrusted.listed.has("reviewer"), "an untrusted project's agent is not registered");
  saveTrust(env, repo, true);
  const trusted = await launchAgent(env, repo, "reviewer");
  assert.equal(trusted.listed.get("reviewer"), "Reviews a change");
  assert.equal(trusted.isError, false, trusted.text);
  assert.ok(trusted.systemPrompt.includes("Report defects with file and line numbers."));
  assert.deepEqual(trusted.tools, ["read", "grep", "find"]);
  assert.equal(trusted.reasoning, "high");
});
