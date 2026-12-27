import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { AgentFile, Harness, HarnessId, RegisterRosetta } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, saveTrust } from "../support/files.ts";
import { loadHarness } from "../support/harness.ts";
import { startSession } from "../support/session.ts";
import { importSource } from "../support/source.ts";
import {
  launchModel,
  registrationObserver,
  type SubagenturaStore,
  subagenturaDouble,
  subagenturaStore,
} from "../support/subagentura.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const discovered: Partial<Record<HarnessId, AgentFile[]>> = {};

function agent(harness: HarnessId, name: string, overrides: Partial<AgentFile> = {}): AgentFile {
  return {
    harness,
    path: join(env.root, harness, "agents", `${name}.md`),
    scope: "user",
    name,
    description: `${name} from ${harness}`,
    systemPrompt: `You are ${name} (${harness}).`,
    unsupported: [],
    ...overrides,
  };
}

async function rosettaWith(ids: readonly HarnessId[]): Promise<ExtensionFactory> {
  const { registerRosetta } = await importSource<{ registerRosetta: RegisterRosetta }>(
    "rosetta.ts",
  );
  const harnesses: Harness[] = [];
  for (const id of ids) {
    const real = await loadHarness(id);
    harnesses.push({
      ...real,
      agents: () => ({ items: discovered[id] ?? [], diagnostics: [] }),
    });
  }
  return (pi) => registerRosetta(pi, harnesses);
}

function repo(name: string, trusted: boolean | undefined): string {
  const dir = env.makeRepo(name);
  if (trusted !== undefined) saveTrust(env, dir, trusted);
  return dir;
}

async function panel(
  options: { cwd: string; store: SubagenturaStore; listener: "double" | "observer" | "none" },
  ids: readonly HarnessId[] = ["claude", "codex"],
): Promise<string[]> {
  const extensions =
    options.listener === "double"
      ? [subagenturaDouble(options.store)]
      : options.listener === "observer"
        ? [registrationObserver(options.store)]
        : [];
  const session = await startSession({
    env,
    cwd: options.cwd,
    confirm: true,
    extensions,
    extension: await rosettaWith(ids),
  });
  await session.prompt("/rosetta");
  await session.end();
  return [...(session.widgets.get("rosetta") ?? [])];
}

const lineFor = (lines: readonly string[], prefix: string) =>
  lines.find((line) => line.startsWith(prefix));

function reset(): void {
  for (const key of Object.keys(discovered)) delete discovered[key as HarnessId];
}

test("PI-43 PI-47: a harness agent is registered on pi-subagentura's runtime event at session start, even when pi-subagentura loads after rosetta, with its description, prompt, tools and thinking level (oracle: pi-subagentura 4.8.0 README, Named agents, runtime registration)", async () => {
  reset();
  discovered.claude = [
    agent("claude", "reviewer", {
      description: "Review a change",
      systemPrompt: "Report defects with file and line numbers.",
      tools: ["read", "grep"],
      thinkingLevel: "high",
    }),
  ];
  const store = subagenturaStore();
  const rosetta = await rosettaWith(["claude"]);
  const session = await startSession({
    env,
    cwd: repo("registered", true),
    extension: (pi) => {
      rosetta(pi);
      subagenturaDouble(store)(pi);
    },
  });
  await session.end();
  assert.deepEqual(
    store.requests.map((request) => request.version),
    [1],
    "precondition: one versioned request",
  );
  assert.deepEqual(store.agents.size, 0, "the registration was disposed at session shutdown");
  assert.deepEqual(store.log, ["register reviewer", "dispose reviewer"]);
  assert.deepEqual(store.requests[0]?.definition, {
    description: "Review a change",
    systemPrompt: "Report defects with file and line numbers.",
    tools: ["read", "grep"],
    thinkingLevel: "high",
  });
});

test('PI-43: without a pi-subagentura listener the request\'s result stays undefined, so no agent counts as registered and /rosetta says pi-subagentura is not loaded (oracle: pi-subagentura 4.8.0 README, Named agents: `if (!request.result) throw new Error("pi-subagentura is not loaded")`)', async () => {
  reset();
  discovered.claude = [agent("claude", "loner")];
  const store = subagenturaStore();
  const lines = await panel({ cwd: repo("unloaded", true), store, listener: "observer" });
  assert.deepEqual(
    store.requests.map((request) => request.name),
    ["loner"],
    "control: rosetta emitted the request",
  );
  assert.match(lineFor(lines, "- loner ") ?? "", /: not registered/);
  assert.ok(
    lines.includes("pi-subagentura is not loaded, so no agents were registered."),
    lines.join("\n"),
  );
});

test("PI-43: two harness agents with one name are registered once: the higher scope wins (managed, project, user), then the earlier harness, and the rest are listed as duplicates (oracle: pi-subagentura 4.8.0 README, a second registration with the same name fails; reason: README Subagents precedence)", async () => {
  reset();
  discovered.claude = [agent("claude", "shared"), agent("claude", "scoped")];
  discovered.codex = [
    agent("codex", "shared"),
    agent("codex", "scoped", { scope: "project" }),
    agent("codex", "solo"),
  ];
  const store = subagenturaStore();
  const lines = await panel({ cwd: repo("dedup", true), store, listener: "double" });
  assert.deepEqual(
    store.requests.map((request) => request.name).sort(),
    ["scoped", "shared", "solo"],
    "each name was requested once",
  );
  const description = (name: string) =>
    (
      store.requests.find((request) => request.name === name)?.definition as {
        description?: string;
      }
    )?.description;
  assert.equal(description("shared"), "shared from claude", "the earlier harness wins a scope tie");
  assert.equal(description("scoped"), "scoped from codex", "a project agent beats a user agent");
  assert.ok(!store.log.some((entry) => entry.startsWith("refuse")), store.log.join("\n"));
  const duplicates = lines.slice(lines.indexOf("Agents left out as duplicates:") + 1);
  assert.ok(
    duplicates.some((line) => line.startsWith("- shared (Codex, user,")),
    lines.join("\n"),
  );
  assert.ok(
    duplicates.some((line) => line.startsWith("- scoped (Claude Code, user,")),
    lines.join("\n"),
  );
});

test("PI-45: an agent named like a pi-subagentura profile file in Pi's agent directory, or in a trusted project's .pi/agents with PI_SUBAGENTURA_PROJECT_AGENTS=1, is not registered and /rosetta reports the clash (oracle: pi-subagentura 4.8.0 src/named-agents.ts directories and lookup, lines 149-180)", async () => {
  reset();
  const cwd = repo("clash", true);
  env.write(join(env.agentDir, "agents", "taken.md"), "---\nname: taken\n---\nmine\n");
  env.write(join(cwd, ".pi", "agents", "local.md"), "---\nname: local\n---\nmine\n");
  discovered.claude = [agent("claude", "taken"), agent("claude", "local"), agent("claude", "free")];
  process.env.PI_SUBAGENTURA_PROJECT_AGENTS = "1";
  const store = subagenturaStore();
  let lines: string[];
  try {
    lines = await panel({ cwd, store, listener: "double" });
  } finally {
    delete process.env.PI_SUBAGENTURA_PROJECT_AGENTS;
  }
  assert.deepEqual(
    store.requests.map((request) => request.name),
    ["free"],
    "control: an agent without a profile file was registered",
  );
  assert.match(lineFor(lines, "- taken ") ?? "", /profile .*agents\/taken\.md has the same name/);
  assert.match(
    lineFor(lines, "- local ") ?? "",
    /profile .*\.pi\/agents\/local\.md has the same name/,
  );
});

test("PI-46: a harness model is registered as the exact provider/id Pi's registry knows: the first candidate under the harness's provider, else an id only one provider has; an unknown or ambiguous one is dropped and reported (oracle: pi-subagentura 4.8.0 README, Named agents, model resolution, lines 665-667)", async () => {
  reset();
  discovered.claude = [
    agent("claude", "aliased", {
      model: {
        provider: "anthropic",
        ids: ["claude-none-0", "claude-sonnet-4-6"],
        written: "sonnet",
      },
    }),
    agent("claude", "elsewhere", {
      model: { provider: "openai", ids: ["faux-1"], written: "faux-1" },
    }),
    agent("claude", "unknown", {
      model: { provider: "anthropic", ids: ["claude-none-1"], written: "nope" },
    }),
    agent("claude", "ambiguous", {
      model: { provider: "nobody", ids: ["claude-haiku-4-5"], written: "haiku" },
    }),
  ];
  const store = subagenturaStore();
  const cwd = repo("models", true);
  let known: Array<{ provider: string; id: string }> = [];
  const session = await startSession({
    env,
    cwd,
    confirm: true,
    extensions: [
      subagenturaDouble(store),
      (pi) => {
        pi.on("session_start", (_event, ctx) => {
          known = ctx.modelRegistry
            .getAll()
            .map((model) => ({ provider: model.provider, id: model.id }));
        });
      },
    ],
    extension: await rosettaWith(["claude"]),
  });
  await session.prompt("/rosetta");
  await session.end();
  const lines = [...(session.widgets.get("rosetta") ?? [])];
  const model = (name: string) =>
    (store.requests.find((request) => request.name === name)?.definition as { model?: string })
      ?.model;
  assert.equal(
    known.filter((item) => item.id === "claude-haiku-4-5").length > 1,
    true,
    "precondition: several providers serve claude-haiku-4-5",
  );
  assert.equal(model("aliased"), "anthropic/claude-sonnet-4-6");
  assert.equal(launchModel(known, model("aliased") ?? ""), "anthropic/claude-sonnet-4-6");
  assert.equal(model("elsewhere"), "faux/faux-1");
  assert.equal(launchModel(known, model("elsewhere") ?? ""), "faux/faux-1");
  assert.equal(model("unknown"), undefined, "an unknown model is left out");
  assert.equal(model("ambiguous"), undefined, "an ambiguous model is left out");
  assert.equal(
    store.log.filter((entry) => entry.startsWith("register")).length,
    4,
    "an agent whose model was dropped is still registered",
  );
  assert.match(lineFor(lines, "- unknown ") ?? "", /registered; model dropped: nope/);
  assert.match(lineFor(lines, "- ambiguous ") ?? "", /registered; model dropped: haiku/);
});

test("PI-47 PI-43: a reload disposes the agents registered before it, then registers them again from the reloaded extensions (oracle: Pi 1.11.0 AgentSession.reload fires session_shutdown before the new session_start; pi-subagentura README: a second registration with the same name fails)", async () => {
  reset();
  discovered.claude = [agent("claude", "survivor")];
  const store = subagenturaStore();
  const session = await startSession({
    env,
    cwd: repo("reload", true),
    extensions: [subagenturaDouble(store)],
    extension: await rosettaWith(["claude"]),
  });
  await session.session.reload();
  const afterReload = [...store.log];
  await session.end();
  assert.deepEqual(afterReload, ["register survivor", "dispose survivor", "register survivor"]);
});

test("PI-44: every registration request passes pi-subagentura's checks: an agent whose name or prompt it would refuse is reported instead, a multi-line or long description is flattened and shortened to 1024 characters, and a tool name it would refuse is dropped (oracle: pi-subagentura 4.8.0 src/named-agents.ts definition, lines 35-110)", async () => {
  reset();
  discovered.claude = [
    agent("claude", "bad name"),
    agent("claude", "huge", { systemPrompt: "x".repeat(64 * 1024 + 1) }),
    agent("claude", "wordy", { description: `first line\nsecond line ${"y".repeat(2000)}` }),
    agent("claude", "tooled", { tools: ["read", "bad tool"] }),
  ];
  const store = subagenturaStore();
  const lines = await panel({ cwd: repo("checks", true), store, listener: "double" });
  const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/;
  assert.deepEqual(
    store.requests.map((request) => request.name),
    ["wordy", "tooled"],
    "control: the acceptable agents were requested",
  );
  for (const request of store.requests) {
    const definition = request.definition as { description: string; tools?: string[] };
    assert.match(String(request.name), identifier);
    assert.ok(definition.description.length <= 1024, "description within 1024 characters");
    assert.ok(
      ![...definition.description].some((char) => {
        const code = char.charCodeAt(0);
        return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
      }),
      "no control characters",
    );
    for (const tool of definition.tools ?? []) assert.match(tool, identifier);
  }
  assert.deepEqual(
    (store.requests[1]?.definition as { tools?: string[] } | undefined)?.tools,
    ["read"],
    "the acceptable tool stays",
  );
  assert.match(lineFor(lines, "- bad name ") ?? "", /not registered: /);
  assert.match(lineFor(lines, "- huge ") ?? "", /not registered: .*64 KiB/);
});
