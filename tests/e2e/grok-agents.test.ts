import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { launchAgent } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());

test("GK-38 GK-40 GK-41: pi-subagentura runs a Grok agent file on its body with its tools in Pi's names, glob included, and its effort, and a trusted project agent with capabilityMode read-only gets only Pi's reading tools, which its disallowedTools does not narrow (oracle: Grok 2.0.30 user guide, Agents vs Personas, '`.md` files in `.grok/agents/` or `~/.grok/agents/`', and Capability Modes table; grok 2.0.30 capture lifecycle, the init's tools list glob; the 2.0.30 binary's 'agent-host: native can't read the agent's disallowedTools')", async () => {
  env.write(
    join(env.grokHome, "agents", "reviewer.md"),
    [
      "---",
      "name: reviewer",
      "description: Review a change",
      "tools: Read, grep, run_terminal_command, glob",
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
    "---\nname: scout\ndescription: Look around\ncapabilityMode: read-only\ndisallowedTools: [read_file, grep]\n---\nOnly read.\n",
  );
  saveTrust(env, repo, true);
  const reviewer = await launchAgent(env, repo, "reviewer");
  assert.deepEqual([...reviewer.listed.keys()].sort(), ["reviewer", "scout"]);
  assert.equal(reviewer.isError, false, reviewer.text);
  assert.ok(reviewer.systemPrompt.includes("Report defects with file and line numbers."));
  assert.deepEqual(reviewer.tools, ["bash", "read", "grep", "find", "ls"]);
  assert.equal(reviewer.reasoning, "high");
  const scout = await launchAgent(env, repo, "scout");
  assert.equal(scout.isError, false, scout.text);
  assert.ok(scout.systemPrompt.includes("Only read."));
  assert.deepEqual(scout.tools, ["read", "grep", "find", "ls"]);
});
