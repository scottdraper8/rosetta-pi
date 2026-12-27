import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { AgentFile, Harness, HookDiscoveryContext } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const agentFile = (name: string, extra = "", body = `You are ${name}.`) =>
  `---\nname: ${name}\ndescription: The ${name} agent\n${extra}---\n${body}\n`;

function scenario(label: string) {
  const repo = env.makeRepo(label);
  const home = join(env.root, `${label}-home`);
  const grokHome = join(home, ".grok");
  mkdirSync(grokHome, { recursive: true });
  const context = (
    overrides: Partial<HookDiscoveryContext> = {},
    vars: Record<string, string | undefined> = {},
  ) =>
    discoveryContext(env, {
      cwd: repo,
      homeDir: home,
      env: { ...process.env, GROK_HOME: grokHome, GROK_SUBAGENTS: undefined, ...vars },
      ...overrides,
    });
  return { repo, home, grokHome, context };
}

describe("Grok agents", () => {
  let grok: Harness;
  before(async () => {
    grok = await loadHarness("grok");
  });

  const byName = (items: readonly AgentFile[], name: string) => {
    const found = items.find((item) => item.name === name);
    assert.ok(found, `precondition: agent ${name} is discovered (${items.map((i) => i.name)})`);
    return found;
  };

  test("GK-38: Grok takes .grok/agents in the working directory before its parents up to the repo root, then $GROK_HOME/agents, then $GROK_HOME/bundled/agents, and the first file of a name wins (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/discovery.rs:1-3, 'Searches `.grok/agents/` and `.claude/agents/` from cwd to repo root, then `~/.grok/agents/`')", () => {
    const s = scenario("agents-order");
    const cwd = join(s.repo, "pkg");
    env.write(join(cwd, ".grok", "agents", "shared.md"), agentFile("shared", "", "from cwd"));
    env.write(join(s.repo, ".grok", "agents", "shared.md"), agentFile("shared", "", "from root"));
    env.write(join(s.repo, ".grok", "agents", "root.md"), agentFile("root"));
    env.write(join(s.grokHome, "agents", "root.md"), agentFile("root", "", "from user"));
    env.write(join(s.grokHome, "agents", "mine.md"), agentFile("mine", "", "user"));
    env.write(join(s.grokHome, "bundled", "agents", "mine.md"), agentFile("mine", "", "bundled"));
    env.write(join(s.grokHome, "bundled", "agents", "packaged.md"), agentFile("packaged"));
    const found = grok.agents(s.context({ cwd }));
    const summary = found.items.map((item) => [item.name, item.scope, item.systemPrompt]);
    assert.deepEqual(summary, [
      ["shared", "project", "from cwd"],
      ["root", "project", "You are root."],
      ["mine", "user", "user"],
      ["packaged", "user", "You are packaged."],
    ]);
    assert.ok(
      found.diagnostics.some((item) => item.kind === "skipped" && item.subject === "shared"),
      JSON.stringify(found.diagnostics),
    );
  });

  test("GK-38: when GROK_HOME points elsewhere Grok still reads ~/.grok/agents after $GROK_HOME/agents (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/discovery.rs:174-178, 'Legacy literal ~/.grok, included only when it differs from grok_home')", () => {
    const s = scenario("agents-legacy");
    const elsewhere = join(env.root, "agents-legacy-elsewhere");
    env.write(join(elsewhere, "agents", "first.md"), agentFile("first"));
    env.write(join(s.home, ".grok", "agents", "old.md"), agentFile("old"));
    const names = (grokHome: string) =>
      grok
        .agents(s.context({}, { GROK_HOME: grokHome }))
        .items.map((item) => item.name)
        .sort();
    assert.deepEqual(names(s.grokHome), ["old"], "control: the default home holds only old");
    assert.deepEqual(names(elsewhere), ["first", "old"]);
  });

  test("GK-38: a user or bundled Grok agent named after a built-in agent type does not run, while a project agent of that name does (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/discovery.rs:111, 'Only project-level agents can shadow built-ins. Matches spawn precedence: project > built-in > user > bundled.')", () => {
    const s = scenario("agents-builtin");
    env.write(join(s.grokHome, "agents", "plan.md"), agentFile("plan"));
    env.write(join(s.grokHome, "agents", "codex.md"), agentFile("codex"));
    env.write(join(s.grokHome, "agents", "helper.md"), agentFile("helper"));
    env.write(join(s.repo, ".grok", "agents", "explore.md"), agentFile("explore"));
    const found = grok.agents(s.context());
    assert.deepEqual(
      found.items.map((item) => [item.name, item.scope]),
      [
        ["explore", "project"],
        ["helper", "user"],
      ],
    );
  });

  test("GK-38: Grok's Claude Code agent folders (.claude/agents in the project and home) are reported and left to the Claude Code adapter (oracle: Grok 1.0.116 embedded README, Claude Code Compatibility, '| **Agents**        | `.claude/agents/`, `~/.claude/agents/`               | Loaded as subagents              |')", () => {
    const s = scenario("agents-claude");
    const project = env.write(join(s.repo, ".claude", "agents", "cc.md"), agentFile("cc"));
    const user = env.write(join(s.home, ".claude", "agents", "ccu.md"), agentFile("ccu"));
    env.write(join(s.repo, ".grok", "agents", "native.md"), agentFile("native"));
    const found = grok.agents(s.context());
    assert.deepEqual(
      found.items.map((item) => item.name),
      ["native"],
      "control: native agents load",
    );
    const reported = found.diagnostics
      .filter((item) => item.kind === "unsupported")
      .map((item) => item.path);
    assert.deepEqual(reported.sort(), [join(project, ".."), join(user, "..")].sort());
  });

  test("GK-39: a Grok agent file is YAML frontmatter with a required name and description and a trimmed Markdown body as its prompt; a file without frontmatter, without a description or with an unknown effort is skipped (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/config.rs:1264-1276 and the 1.0.116 binary's 'agent definition did not load, skipping')", () => {
    const s = scenario("agents-format");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "good.md"), agentFile("good", "", "\n\n  Review the diff.  \n\n"));
    env.write(join(dir, "plain.md"), "Just text, no frontmatter.\n");
    env.write(join(dir, "nodesc.md"), "---\nname: nodesc\n---\nBody\n");
    env.write(join(dir, "loud.md"), agentFile("loud", "effort: ultra\n"));
    const found = grok.agents(s.context());
    assert.deepEqual(
      found.items.map((item) => [item.name, item.description, item.systemPrompt]),
      [["good", "The good agent", "Review the diff."]],
    );
    const invalid = found.diagnostics
      .filter((item) => item.kind === "invalid")
      .map((item) => item.subject)
      .sort();
    assert.deepEqual(invalid, ["loud.md", "nodesc.md", "plain.md"]);
  });

  test("GK-39: Grok runs an agent by opening <name>.md in its folder, so a file whose frontmatter name differs from its file name does not run (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/discovery.rs:559, 'let agent_file = agents_dir.join(format!(\"{name}.md\"));')", () => {
    const s = scenario("agents-stem");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "reviewer.md"), agentFile("reviewer"));
    env.write(join(dir, "notes.md"), agentFile("auditor"));
    const found = grok.agents(s.context());
    assert.deepEqual(
      found.items.map((item) => item.name),
      ["reviewer"],
    );
    assert.ok(
      found.diagnostics.some((item) => item.kind === "skipped" && item.subject === "auditor"),
      JSON.stringify(found.diagnostics),
    );
  });

  test("GK-39: Grok agent settings a Pi subagent cannot apply are listed as unsupported, and default values are not (oracle: the 1.0.116 binary's AgentDefinition field strings 'permissionModeskillsdiscoverSkillsinheritSkillsinjectDefaultTools… isolationbackgroundcolorinitialPromptmcpServersmcpInheritancehooksmemory')", () => {
    const s = scenario("agents-unsupported");
    const dir = join(s.repo, ".grok", "agents");
    env.write(
      join(dir, "busy.md"),
      agentFile(
        "busy",
        [
          "permissionMode: bypassPermissions",
          "promptMode: full",
          "isolation: worktree",
          "maxTurns: 4",
          "color: red",
          "skills: [lint]",
          "discoverSkills: false",
          "hooks: {}",
          "memory: project",
          "mcpInheritance: none",
          "",
        ].join("\n"),
      ),
    );
    env.write(
      join(dir, "calm.md"),
      agentFile(
        "calm",
        "permissionMode: default\npromptMode: extend\nisolation: none\nmcpInheritance: all\ndiscoverSkills: true\n",
      ),
    );
    const found = grok.agents(s.context());
    assert.deepEqual(byName(found.items, "calm").unsupported, [], "control: defaults are applied");
    assert.deepEqual(byName(found.items, "busy").unsupported.slice().sort(), [
      "color",
      "hooks",
      "isolation worktree",
      "max turns",
      "mcpInheritance none",
      "memory",
      "permissionMode bypassPermissions",
      "promptMode full",
      "skill discovery off",
      "skills preload",
    ]);
  });

  test("GK-40: a Grok tools allowlist takes Grok tool names and Claude Code names, so Read, Bash and list_dir become Pi read, bash, find and ls, and a tool without a Pi equivalent is listed as unsupported (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-tools/src/types/claude_alias.rs:46-57)", () => {
    const s = scenario("agents-tools");
    const dir = join(s.repo, ".grok", "agents");
    env.write(
      join(dir, "mixed.md"),
      agentFile("mixed", "tools: Read, Bash, list_dir, web_search\n"),
    );
    env.write(
      join(dir, "listed.md"),
      agentFile("listed", "tools:\n  - GrokBuild:search_replace\n"),
    );
    env.write(join(dir, "open.md"), agentFile("open"));
    const found = grok.agents(s.context());
    assert.equal(byName(found.items, "open").tools, undefined, "control: no list keeps every tool");
    const mixed = byName(found.items, "mixed");
    assert.deepEqual(mixed.tools, ["bash", "read", "find", "ls"]);
    assert.deepEqual(mixed.unsupported, ["tool web_search"]);
    assert.deepEqual(byName(found.items, "listed").tools, ["edit"]);
  });

  test("GK-40: a Grok tools allowlist that names a tool Grok does not know keeps the full toolset (oracle: the 1.0.116 binary's 'tools allowlist had unmappable entries; keeping full grok toolset')", () => {
    const s = scenario("agents-unknown-tool");
    env.write(
      join(s.repo, ".grok", "agents", "typo.md"),
      agentFile("typo", "tools: [read_file, raed_file]\n"),
    );
    env.write(
      join(s.repo, ".grok", "agents", "exact.md"),
      agentFile("exact", "tools: [read_file]\n"),
    );
    const found = grok.agents(s.context());
    assert.deepEqual(
      byName(found.items, "exact").tools,
      ["read"],
      "control: a known name restricts",
    );
    assert.equal(byName(found.items, "typo").tools, undefined);
  });

  test("GK-40: Grok's disallowedTools removes tools by Grok name only, so run_terminal_command drops Pi bash and a Claude Code name such as Bash removes nothing (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-agent/src/tool_list.rs:65-68, the denylist filters by tool_id_matches)", () => {
    const s = scenario("agents-deny");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "nosh.md"), agentFile("nosh", "disallowedTools: [run_terminal_command]\n"));
    env.write(join(dir, "vendor.md"), agentFile("vendor", "disallowedTools: [Bash]\n"));
    const found = grok.agents(s.context());
    assert.deepEqual(byName(found.items, "nosh").tools, [
      "read",
      "edit",
      "write",
      "grep",
      "find",
      "ls",
    ]);
    assert.equal(byName(found.items, "vendor").tools, undefined);
  });

  test("GK-40: a Grok capabilityMode limits the agent's tools, read-only to reading and searching and execute to reading and the shell (oracle: Grok 1.0.116 user guide, Subagents, Capability Modes table)", () => {
    const s = scenario("agents-capability");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "reader.md"), agentFile("reader", "capabilityMode: read-only\n"));
    env.write(join(dir, "runner.md"), agentFile("runner", "capabilityMode: Execute\n"));
    env.write(join(dir, "free.md"), agentFile("free", "capabilityMode: all\n"));
    const found = grok.agents(s.context());
    assert.equal(byName(found.items, "free").tools, undefined, "control: all keeps every tool");
    assert.deepEqual(byName(found.items, "reader").tools, ["read", "grep", "find", "ls"]);
    assert.deepEqual(byName(found.items, "runner").tools, ["bash", "read", "grep", "find", "ls"]);
  });

  test("GK-41: a Grok agent's model is an xAI model id tried after its [subagents.models] pin, inherit or no model keeps the parent's, and effort becomes the thinking level (oracle: grok-build 2bdd1d6 crates/codegen/xai-grok-shell/src/agent/subagent/mod.rs:615, 'Precedence: `[subagents.models].{agent_name}` config override > explicit `AgentDefinition` model > the parent session's live sampling config.')", () => {
    const s = scenario("agents-model");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "pinned.md"), agentFile("pinned", "model: grok-4.5\neffort: xhigh\n"));
    env.write(join(dir, "direct.md"), agentFile("direct", "model: grok-4.6\n"));
    env.write(join(dir, "parent.md"), agentFile("parent", "model: inherit\n"));
    env.write(join(s.grokHome, "config.toml"), '[subagents.models]\npinned = "grok-4.7"\n');
    const found = grok.agents(s.context());
    assert.equal(byName(found.items, "parent").model, undefined);
    assert.deepEqual(byName(found.items, "direct").model, {
      providers: ["xai"],
      ids: ["grok-4.6"],
      written: "grok-4.6",
    });
    const pinned = byName(found.items, "pinned");
    assert.deepEqual(pinned.model?.ids, ["grok-4.7", "grok-4.5"]);
    assert.equal(pinned.thinkingLevel, "xhigh");
    assert.equal(byName(found.items, "direct").thinkingLevel, undefined);
  });

  test("GK-42: GROK_SUBAGENTS overrides [subagents] enabled in config.toml, only an explicit false turns Grok subagents off, and [subagents.toggle] turns one agent off (oracle: Grok 1.0.116 user guide, Subagents, 'Only an explicit `enabled = false` turns subagents off.' and grok-build 2bdd1d6 crates/codegen/xai-grok-shell/src/config/mod.rs:372)", () => {
    const s = scenario("agents-switches");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "kept.md"), agentFile("kept"));
    env.write(join(dir, "dropped.md"), agentFile("dropped"));
    const config = join(s.grokHome, "config.toml");
    const names = (vars: Record<string, string | undefined> = {}) =>
      grok
        .agents(s.context({}, vars))
        .items.map((item) => item.name)
        .sort();
    env.write(config, "[subagents]\nmax_depth = 1\n[subagents.toggle]\ndropped = false\n");
    assert.deepEqual(names(), ["kept"]);
    assert.deepEqual(names({ GROK_SUBAGENTS: "Off" }), []);
    env.write(config, "[subagents]\nenabled = false\n");
    assert.deepEqual(names(), []);
    assert.deepEqual(names({ GROK_SUBAGENTS: "1" }), ["dropped", "kept"]);
    const off = grok.agents(s.context());
    assert.ok(
      off.diagnostics.some((item) => item.kind === "disabled"),
      JSON.stringify(off.diagnostics),
    );
  });
});
