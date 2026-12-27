import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AgentFile, RegisterRosetta } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat } from "../support/files.ts";
import { loadHarness } from "../support/harness.ts";
import { startSession } from "../support/session.ts";
import { importSource } from "../support/source.ts";
import { subagenturaDouble, subagenturaStore } from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const agent = (name: string, scope: AgentFile["scope"]): AgentFile => ({
  harness: "claude",
  path: join(scope === "project" ? env.repo : env.home, ".claude", "agents", `${name}.md`),
  scope,
  name,
  description: `${name} agent`,
  systemPrompt: `You are ${name}.`,
  unsupported: [],
});

test("PI-43: a project agent waits for Rosetta's trust decision: it is listed in the trust question and as withheld, and /rosetta trust disposes the registered agents and registers them again with the project agent (reason: README Project trust and Subagents; oracle for re-registration: pi-subagentura 4.8.0 README, a second registration with the same name fails)", async () => {
  const claude = await loadHarness("claude");
  const { registerRosetta } = await importSource<{ registerRosetta: RegisterRosetta }>(
    "rosetta.ts",
  );
  const store = subagenturaStore();
  const session = await startSession({
    env,
    confirm: false,
    extensions: [subagenturaDouble(store)],
    extension: (pi) =>
      registerRosetta(pi, [
        {
          ...claude,
          agents: () => ({
            items: [agent("planner", "project"), agent("helper", "user")],
            diagnostics: [],
          }),
        },
      ]),
  });
  const beforeTrust = [...store.log];
  await session.prompt("/rosetta");
  const panel = [...(session.widgets.get("rosetta") ?? [])];
  await session.prompt("/rosetta trust");
  const afterTrust = [...store.log];
  await session.end();
  assert.equal(session.confirms.length, 1, "precondition: Rosetta asked about trust once");
  assert.match(session.confirms[0]?.message ?? "", /claude agent planner: /);
  assert.deepEqual(beforeTrust, ["register helper"], "the project agent was withheld");
  assert.ok(
    panel.some(
      (line) =>
        line.startsWith("- planner (Claude Code, project,") &&
        line.endsWith("(not loaded until the project is trusted)"),
    ),
    panel.join("\n"),
  );
  assert.deepEqual(afterTrust, [
    "register helper",
    "dispose helper",
    "register planner",
    "register helper",
  ]);
});
