import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { launchAgent } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

test("AG-59 AG-60: an Antigravity project agent waits for rosetta's trust decision, then pi-subagentura runs it on its body with the Pi tools its list names under excludeDefaultComponents (oracle: Antigravity subagents docs, Custom subagent locations and frontmatter fields; workspace-trust docs, workspace agent files are blocked in Restricted Mode)", async () => {
  const repo = env.makeRepo("antigravity-agents");
  env.write(
    join(repo, ".agents", "agents", "reviewer", "agent.md"),
    "---\nname: reviewer\ndescription: Reviews a change\nexcludeDefaultComponents: true\ntools:\n  - read_file\n  - grep_search\n---\nReport defects with file and line numbers.\n",
  );
  saveTrust(env, repo, false);
  const untrusted = await launchAgent(env, repo, "reviewer");
  assert.ok(!untrusted.listed.has("reviewer"), "an untrusted project's agent is not registered");
  saveTrust(env, repo, true);
  const trusted = await launchAgent(env, repo, "reviewer");
  assert.equal(trusted.listed.get("reviewer"), "Reviews a change");
  assert.equal(trusted.isError, false, trusted.text);
  assert.ok(trusted.systemPrompt.includes("Report defects with file and line numbers."));
  assert.deepEqual(trusted.tools, ["read", "grep"]);
});
