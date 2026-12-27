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

test("AG-59 AG-60: an Antigravity project agent waits for rosetta's trust decision, then reaches pi-subagentura with its body as prompt, the Pi tools its list names under excludeDefaultComponents and the google model of its tier (oracle: Antigravity subagents docs, Custom subagent locations and frontmatter fields; workspace-trust docs, workspace agent files are blocked in Restricted Mode)", async () => {
  const repo = env.makeRepo("antigravity-agents");
  env.write(
    join(repo, ".agents", "agents", "reviewer", "agent.md"),
    "---\nname: reviewer\ndescription: Reviews a change\nmodel: pro\nexcludeDefaultComponents: true\ntools:\n  - read_file\n  - grep_search\n---\nReport defects with file and line numbers.\n",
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
    tools: ["read", "grep"],
    model: "google/gemini-pro-latest",
  });
});
