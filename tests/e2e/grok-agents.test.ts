import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { saveTrust } from "../support/files.ts";
import { startSession } from "../support/session.ts";
import { subagenturaDouble, subagenturaStore } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());

test("GK-38 GK-40 GK-41: in a Pi session a Grok agent file is registered with pi-subagentura as its body, its tools in Pi's names, an xai model and its effort, and a trusted project agent with capabilityMode read-only gets only Pi's reading tools (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/discovery.rs:1-2; Grok 1.0.116 user guide, Subagents, Capability Modes table; crates/codegen/xai-grok-shell/src/agent/subagent/mod.rs:615)", async () => {
  env.write(
    join(env.grokHome, "agents", "reviewer.md"),
    [
      "---",
      "name: reviewer",
      "description: Review a change",
      "tools: Read, grep, run_terminal_command",
      "model: grok-4.6",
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
  const store = subagenturaStore();
  const session = await startSession({ env, cwd: repo, extensions: [subagenturaDouble(store)] });
  await session.end();
  const definitions = Object.fromEntries(
    store.requests.map((request) => [request.name, request.definition]),
  );
  assert.deepEqual(Object.keys(definitions).sort(), ["reviewer", "scout"]);
  assert.deepEqual(definitions.reviewer, {
    description: "Review a change",
    systemPrompt: "Report defects with file and line numbers.",
    tools: ["bash", "read", "grep"],
    model: "xai/grok-4.6",
    thinkingLevel: "high",
  });
  assert.deepEqual(definitions.scout, {
    description: "Look around",
    systemPrompt: "Only read.",
    tools: ["read", "grep", "find", "ls"],
  });
});
