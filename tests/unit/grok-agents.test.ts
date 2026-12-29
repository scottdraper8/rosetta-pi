import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { AgentFile, Harness, HookDiscoveryContext } from "../../src/harnesses/types.ts";
import { type Capture, grokCapture } from "../support/captures.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const agentFile = (name: string, extra = "", body = `You are ${name}.`) =>
  `---\nname: ${name}\ndescription: The ${name} agent\n${extra}---\n${body}\n`;

interface InspectedAgent {
  name: string;
  description: string;
  source: { type: string; path?: string };
}

interface Inspect {
  agents: InspectedAgent[];
}

type InspectCapture = Capture & {
  grokHome?: Record<string, string>;
  homeFiles?: Record<string, string>;
  inspect: Inspect;
  inspectFrom?: Record<string, Inspect>;
};

function scenario(label: string, repo = true) {
  const root = join(env.root, label);
  if (repo) env.makeRepo(label);
  else mkdirSync(root, { recursive: true });
  const home = join(env.root, `${label}-home`);
  const grokHome = join(home, ".grok");
  mkdirSync(grokHome, { recursive: true });
  const context = (
    overrides: Partial<HookDiscoveryContext> = {},
    vars: Record<string, string | undefined> = {},
  ) =>
    discoveryContext(env, {
      cwd: root,
      homeDir: home,
      env: { ...process.env, GROK_HOME: grokHome, GROK_SUBAGENTS: undefined, ...vars },
      ...overrides,
    });
  return { repo: root, home, grokHome, context };
}

function replay(name: string, label: string, repo: boolean) {
  const capture = grokCapture(name) as InspectCapture;
  const s = scenario(label, repo);
  for (const [path, text] of Object.entries(capture.files)) env.write(join(s.repo, path), text);
  for (const [path, text] of Object.entries(capture.grokHome ?? {}))
    env.write(join(s.grokHome, path), text.split("<capture>").join(env.root));
  for (const [path, text] of Object.entries(capture.homeFiles ?? {}))
    env.write(join(s.home, path), text);
  const cwdOf = (placeholder: string) => placeholder.replace("<project>", s.repo);
  const expected = (inspect: Inspect, type: string) =>
    inspect.agents
      .filter((agent) => agent.source.type === type)
      .filter((agent) => !agent.source.path?.includes("/.claude/agents/"))
      .map((agent) => [
        agent.name,
        agent.description,
        (agent.source.path ?? "").replace("<project>", s.repo).replace("<grok-home>", s.grokHome),
      ])
      .sort();
  return { capture, s, cwdOf, expected };
}

const summary = (items: readonly AgentFile[]) =>
  items.map((item) => [item.name, item.description, item.path]).sort();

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

  test("GK-38 GK-39 GK-79: launched in pkg or at the repo root, Grok's .grok/agents files load as grok inspect lists them: the working directory's level first, a project explore in place of the built-in, a numeric description as text, mismatch.md under its frontmatter name, and nothing from a file without frontmatter, description or a valid effort, a subfolder, .cursor/agents, .agents/agents or a .MD file (oracle: grok 2.0.30 capture resources-layout, inspect agents from <project>/pkg and inspectFrom from <project>)", () => {
    const { capture, s, cwdOf, expected } = replay("resources-layout", "agents-layout", true);
    const launches: Array<[string, Inspect | undefined]> = [
      [capture.cwd, capture.inspect],
      ["<project>", capture.inspectFrom?.[""]],
    ];
    for (const [cwd, inspect] of launches) {
      assert.ok(inspect, `precondition: the capture inspected from ${cwd}`);
      const found = grok.agents(s.context({ cwd: cwdOf(cwd) }));
      assert.ok(
        found.items.every((item) => item.scope === "project"),
        "precondition: only project agents",
      );
      assert.deepEqual(summary(found.items), expected(inspect, "project"), `launched in ${cwd}`);
    }
    const invalid = grok
      .agents(s.context({ cwd: cwdOf(capture.cwd) }))
      .diagnostics.filter((item) => item.kind === "invalid")
      .map((item) => item.subject)
      .sort();
    assert.deepEqual(invalid, ["badeffort.md", "nodesc.md", "nofm.md"]);
  });

  test("GK-38 GK-79 GK-43: $GROK_HOME/agents files are user agents, a user plan does not replace the built-in while a user cursor loads, and $GROK_HOME/bundled/agents, which Grok counts as built-in, is reported and not registered (oracle: grok 2.0.30 capture home-resources, inspect agents lists ua and cursor with source user, the built-in plan, and ba with source builtin; Grok 2.0.30 user guide, Built-in Agent Types, 'Built-in names and xAI-bundled agents are not listed.')", () => {
    const { capture, s, expected } = replay("home-resources", "agents-home", false);
    const found = grok.agents(s.context());
    assert.ok(
      capture.inspect.agents.some((agent) => agent.name === "ba"),
      "precondition: grok listed the bundled agent",
    );
    assert.deepEqual(summary(found.items), expected(capture.inspect, "user"));
    const skipped = found.diagnostics
      .filter((item) => item.kind === "skipped")
      .map((item) => [item.subject, item.path]);
    assert.deepEqual(skipped.sort(), [
      ["agents", join(s.grokHome, "bundled", "agents")],
      ["plan", join(s.grokHome, "agents", "plan.md")],
    ]);
  });

  test("GK-38 GK-39 GK-79: a project agent wins over a user agent of its name (dup, codex) and a user agent over a bundled one, user agents named general-purpose, explore or plan are dropped while agent-profile names such as grok-build or codex load, a numeric name loads as its source text, and ~/.claude/agents, which Grok reads after $GROK_HOME/agents, is left to the Claude Code adapter (oracle: grok 2.0.30 capture agent-precedence, inspect agents lists dup from <project>/.grok/agents, ub from <grok-home>/agents, the three built-ins with source builtin, 7 and 1.50 with description 2.50, and hca from <home>/.claude/agents after cdup from <grok-home>/agents)", () => {
    const { capture, s, expected } = replay("agent-precedence", "agents-precedence", true);
    const listed = (type: string) =>
      capture.inspect.agents.filter((agent) => agent.source.type === type).map((a) => a.name);
    assert.deepEqual(listed("builtin"), ["general-purpose", "explore", "plan"]);
    assert.ok(listed("user").includes("hca"), "precondition: grok read ~/.claude/agents");
    const found = grok.agents(s.context());
    assert.deepEqual(
      summary(found.items),
      [...expected(capture.inspect, "project"), ...expected(capture.inspect, "user")].sort(),
    );
    const skipped = found.diagnostics
      .filter((item) => item.kind === "skipped")
      .map((item) => [item.subject, item.path]);
    assert.deepEqual(
      skipped.sort(),
      [
        ["agents", join(s.grokHome, "bundled", "agents")],
        ["codex", join(s.grokHome, "agents", "codex.md")],
        ["dup", join(s.grokHome, "agents", "dup.md")],
        ["explore", join(s.grokHome, "agents", "explore.md")],
        ["general-purpose", join(s.grokHome, "agents", "general-purpose.md")],
        ["plan", join(s.grokHome, "agents", "plan.md")],
      ].sort(),
    );
    const reported = found.diagnostics
      .filter((item) => item.kind === "unsupported")
      .map((item) => item.path);
    assert.deepEqual(reported, [join(s.home, ".claude", "agents")]);
  });

  test("GK-38: outside a repository only the working directory's .grok/agents is read, not its parent's (oracle: grok 2.0.30 capture no-repo, inspect agents lists ca from <project>/sub/.grok/agents and not pa from <project>/.grok/agents)", () => {
    const { capture, s, cwdOf, expected } = replay("no-repo", "agents-no-repo", false);
    const found = grok.agents(s.context({ cwd: cwdOf(capture.cwd) }));
    assert.deepEqual(summary(found.items), expected(capture.inspect, "project"));
  });

  test("GK-38: Grok's Claude Code agent folders (.claude/agents in the project and home) are reported and left to the Claude Code adapter (oracle: grok 2.0.30 capture discovery, inspect agents lists claude-helper from <project>/.claude/agents/claude-helper.md, and the 2.0.30 binary's '.grok/agents.claude/agents.grokagents.claudebundled')", () => {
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

  test("GK-39: Grok agent settings a Pi subagent cannot apply are listed as unsupported, and default values are not (oracle: the 2.0.30 binary's AgentDefinition field strings 'promptModetoolConfigcapabilityModepermissionModeskillsdiscoverSkillsinheritSkillsinjectDefaultToolstoolsdisallowedToolseffortisolationbackgroundcolorinitialPromptmcpServersmcpInheritancehooksmemory' and 'maxTurns must be greater than 0')", () => {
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

  test("GK-40: a Grok tools allowlist takes Grok tool names and Claude Code names, so Read, Bash, list_dir and glob become Pi read, bash, find and ls, and a Grok tool without a Pi equivalent, such as web_search, Delete or image_gen, is listed as unsupported (oracle: Grok 2.0.30 user guide, MCP inheritance, 'tools: search_tool, use_tool, Read', and Tool Name Aliases, '`Bash` → `run_terminal_command`'; grok 2.0.30 capture lifecycle, the init's tools list glob, Delete, image_gen and web_search)", () => {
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
    env.write(join(dir, "globber.md"), agentFile("globber", "tools: [glob, Delete, image_gen]\n"));
    env.write(join(dir, "open.md"), agentFile("open"));
    const found = grok.agents(s.context());
    assert.equal(byName(found.items, "open").tools, undefined, "control: no list keeps every tool");
    const mixed = byName(found.items, "mixed");
    assert.deepEqual(mixed.tools, ["bash", "read", "find", "ls"]);
    assert.deepEqual(mixed.unsupported, ["tool web_search"]);
    assert.deepEqual(byName(found.items, "listed").tools, ["edit"]);
    const globber = byName(found.items, "globber");
    assert.deepEqual(globber.tools, ["find", "ls"]);
    assert.deepEqual(globber.unsupported, ["tool Delete", "tool image_gen"]);
  });

  test("GK-40: a Grok tools allowlist entry that names no tool grants nothing and is reported, and the rest of the list still restricts the agent (oracle: Grok 2.0.30 user guide, Tool Filtering, 'A `--tools` entry that names no tool leaves the other tools available.'; reason: 2.0.30 does not say what such an entry does in an agent file, and the guide's rule for --tools is the nearest)", () => {
    const s = scenario("agents-unknown-tool");
    env.write(
      join(s.repo, ".grok", "agents", "typo.md"),
      agentFile("typo", "tools: [read_file, raed_file]\n"),
    );
    const found = grok.agents(s.context());
    assert.deepEqual(byName(found.items, "typo").tools, ["read"]);
    assert.ok(
      found.diagnostics.some(
        (item) =>
          item.kind === "skipped" && item.subject === "typo" && item.message.includes("raed_file"),
      ),
      JSON.stringify(found.diagnostics),
    );
  });

  test("GK-40: Grok's daemon route does not apply disallowedTools, so it removes no tool and is reported (oracle: the 2.0.30 binary's daemon-route agent bridge warning 'agent-host: native can't read the agent's disallowedTools')", () => {
    const s = scenario("agents-deny");
    const dir = join(s.repo, ".grok", "agents");
    env.write(join(dir, "nosh.md"), agentFile("nosh", "disallowedTools: [run_terminal_command]\n"));
    env.write(
      join(dir, "both.md"),
      agentFile("both", "tools: [read_file, run_terminal_command]\ndisallowedTools: [Bash]\n"),
    );
    const found = grok.agents(s.context());
    assert.equal(byName(found.items, "nosh").tools, undefined);
    assert.deepEqual(byName(found.items, "both").tools, ["bash", "read"]);
    const reported = found.diagnostics
      .filter((item) => item.kind === "skipped" && item.message.includes("disallowedTools"))
      .map((item) => item.subject)
      .sort();
    assert.deepEqual(reported, ["both", "nosh"]);
  });

  test("GK-40: a Grok capabilityMode limits the agent's tools, read-only to reading and searching and execute to reading and the shell (oracle: Grok 2.0.30 user guide, Capability Modes, 'Read, search, and inspect (also web search and LSP); no file edits or shell.' and 'Read, plus run shell commands and background tasks. No file edits.')", () => {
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

  test("GK-41: a [subagents.models] pin is the agent's only model, so a pin Pi does not serve leaves the parent's model rather than the file's; without a pin the file's xAI model id is used, inherit or no model keeps the parent's, and effort becomes the thinking level (oracle: the 2.0.30 binary's 'agent-host: [subagents.models] names a model this launch doesn't serve, so that subagent runs on its parent's model' and 'Agent definition model references unknown model, falling through to inherit')", () => {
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
    assert.deepEqual(pinned.model?.ids, ["grok-4.7"]);
    assert.equal(pinned.thinkingLevel, "xhigh");
    assert.equal(byName(found.items, "direct").thinkingLevel, undefined);
  });

  test("GK-42: GROK_SUBAGENTS overrides [subagents] enabled in config.toml, only an explicit false turns Grok subagents off, and [subagents.toggle] turns one agent off (oracle: Grok 2.0.30 user guide, Disabling Subagents, 'Disable subagents with a CLI flag, an environment variable, or the config file (highest priority first).' and 'Only an explicit `enabled = false` turns subagents off.', and Per-Type Toggles and Model Overrides)", () => {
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
