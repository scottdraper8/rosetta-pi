import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { launchAgent } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());

test("GK-38 GK-40 GK-41: pi-subagentura runs a Grok agent file on its body with its tools in Pi's names and its effort, and a trusted project agent with capabilityMode read-only gets only Pi's reading tools (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/discovery.rs:1-2; Grok 1.0.116 user guide, Subagents, Capability Modes table)", async () => {
  env.write(
    join(env.grokHome, "agents", "reviewer.md"),
    [
      "---",
      "name: reviewer",
      "description: Review a change",
      "tools: Read, grep, run_terminal_command",
      "model: faux-1",
      "effort: high",
      "---",
      "",
      "Report defects with file and line numbers.",
      "",
    ].join("\n"),
  );
  const repo = env.makeRepo("grok-agents");
  env.write(
    join(repo, ".grok", "agents", "scout.md"),
    "---\nname: scout\ndescription: Look around\ncapabilityMode: read-only\n---\nOnly read.\n",
  );
  saveTrust(env, repo, true);
  const reviewer = await launchAgent(env, repo, "reviewer");
  assert.deepEqual([...reviewer.listed.keys()].sort(), ["reviewer", "scout"]);
  assert.equal(reviewer.isError, false, reviewer.text);
  assert.ok(reviewer.systemPrompt.includes("Report defects with file and line numbers."));
  assert.deepEqual(reviewer.tools, ["bash", "read", "grep"]);
  assert.equal(reviewer.reasoning, "high");
  const scout = await launchAgent(env, repo, "scout");
  assert.equal(scout.isError, false, scout.text);
  assert.ok(scout.systemPrompt.includes("Only read."));
  assert.deepEqual(scout.tools, ["read", "grep", "find", "ls"]);
});
