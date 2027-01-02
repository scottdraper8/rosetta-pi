import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { AgentFile, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv, json } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

const agentFile = (name: string, extra = "", body = `You are ${name}.`) =>
  `---\nname: ${name}\ndescription: The ${name} agent\n${extra}---\n${body}\n`;

describe("Antigravity agents", () => {
  let harness: Harness;
  before(async () => {
    harness = await loadHarness("antigravity");
  });

  const agents = (cwd: string, homeDir = join(env.root, "empty-home")) =>
    harness.agents(discoveryContext(env, { cwd, homeDir }));

  const named = (items: readonly AgentFile[], name: string) => {
    const found = items.find((item) => item.name === name);
    assert.ok(found, `precondition: agent ${name} is found (${items.map((item) => item.name)})`);
    return found;
  };

  test("AG-59: agents/<name>.md and agents/<name>/agent.md load one level deep from the personal folder's .agents, then each project .agents/.agent/_agents/_agent folder from the working directory outward, then ~/.gemini/config/agents, in that precedence (oracle: Antigravity subagents docs, Custom subagent locations; customization-discovery docs, Which customization wins)", () => {
    const repo = env.makeRepo("agent-folders");
    const cwd = join(repo, "pkg");
    const home = join(env.root, "agent-folders-home");
    env.write(join(repo, ".gemini", "config.json"), json({ personal_customization_dir: "me" }));
    env.write(join(repo, "me", ".agents", "agents", "shared.md"), agentFile("shared", "", "mine"));
    env.write(join(cwd, ".agents", "agents", "shared.md"), agentFile("shared", "", "pkg"));
    env.write(join(repo, "_agents", "agents", "folder", "agent.md"), agentFile("folder"));
    env.write(join(repo, ".agents", "agents", "deep", "more", "agent.md"), agentFile("deep"));
    env.write(join(home, ".gemini", "config", "agents", "global.md"), agentFile("global"));

    const items = agents(cwd, home).items;
    assert.deepEqual(
      items.map((item) => [item.name, item.scope, item.systemPrompt]),
      [
        ["shared", "project", "mine"],
        ["shared", "project", "pkg"],
        ["folder", "project", "You are folder."],
        ["global", "user", "You are global."],
      ],
    );
    assert.ok(items.every((item) => item.harness === "antigravity"));
  });

  test("AG-59: a file without a name or a description is reported invalid; a folder with only agent.json is reported unsupported; the trimmed body is the system prompt (oracle: agy 1.6.7 loadMDAgent 'Markdown agent at %s is missing name or description in frontmatter'; subagents docs, 'The content following the YAML `---` delimiter defines the subagent’s system prompt.')", () => {
    const repo = env.makeRepo("agent-required");
    const dir = join(repo, ".agents", "agents");
    env.write(join(dir, "nameless.md"), "---\ndescription: No name\n---\nBody\n");
    env.write(join(dir, "plain.md"), "Just a prompt.\n");
    env.write(join(dir, "json", "agent.json"), json({ name: "json" }));
    env.write(join(dir, "good.md"), agentFile("good", "", "\n\n# Role\nReview.\n\n"));
    const found = agents(repo);
    assert.deepEqual(
      found.items.map((item) => [item.name, item.systemPrompt]),
      [["good", "# Role\nReview."]],
    );
    assert.deepEqual(
      found.diagnostics.map((item) => item.kind),
      ["unsupported", "invalid", "invalid"],
    );
  });

  test("AG-60: disabled: true and subagent: false leave the agent out; an unknown model tier or commandExecutionPolicy makes it invalid (oracle: agy 1.6.7 changelog 1.1.5 'custom agents that declare `subagent: false`'; modelutils.ParseModelTier 'Invalid model tier %v'; subagents docs, commandExecutionPolicy off, auto, eager, sandbox)", () => {
    const repo = env.makeRepo("agent-excluded");
    const dir = join(repo, ".agents", "agents");
    env.write(join(dir, "off.md"), agentFile("off", "disabled: true\n"));
    env.write(join(dir, "main.md"), agentFile("main", "subagent: false\n"));
    env.write(join(dir, "tier.md"), agentFile("tier", "model: ultra\n"));
    env.write(join(dir, "policy.md"), agentFile("policy", "commandExecutionPolicy: always\n"));
    env.write(
      join(dir, "ok.md"),
      agentFile("ok", "subagent: true\ncommandExecutionPolicy: Auto\n"),
    );
    const found = agents(repo);
    assert.deepEqual(
      found.items.map((item) => item.name),
      ["ok"],
    );
    assert.deepEqual(
      found.diagnostics.map((item) => [item.subject, item.kind]),
      [
        ["main", "disabled"],
        ["off", "disabled"],
        ["policy", "invalid"],
        ["tier", "invalid"],
      ],
    );
  });

  test("AG-60: model tiers flash, pro and flash_lite (trimmed, any case) name the Gemini family of the tier under google and google-vertex, and inherit keeps the parent's model (oracle: subagents docs, '`model` | `string` | `inherit` | Model tier used when invoked (`inherit`, `flash`, or `pro`)'; agy 1.6.7 MODEL_TIER_FLASH_LITE)", () => {
    const repo = env.makeRepo("agent-model");
    const dir = join(repo, ".agents", "agents");
    env.write(join(dir, "fast.md"), agentFile("fast", "model: ' Flash '\n"));
    env.write(join(dir, "smart.md"), agentFile("smart", "model: pro\n"));
    env.write(join(dir, "lite.md"), agentFile("lite", "model: flash_lite\n"));
    env.write(join(dir, "parent.md"), agentFile("parent", "model: inherit\n"));
    const items = agents(repo).items;
    const fast = named(items, "fast").model;
    assert.deepEqual(fast?.providers, ["google", "google-vertex"]);
    assert.equal(fast?.written, " Flash ");
    assert.deepEqual(
      ["fast", "smart", "lite"].map((name) => named(items, name).model?.family?.name),
      ["flash", "pro", "flash_lite"],
    );
    assert.equal(named(items, "parent").model, undefined);
  });

  test("AG-60: with excludeDefaultComponents the listed Antigravity tools become exactly the Pi tools, otherwise the usual tools are kept; tools Pi lacks, MCP tools and unsupported fields are listed as unsupported (oracle: agy 1.6.7 changelog 1.2.1 excludeDefaultComponents 'opt out of default prompt sections and built-in tools' and 1.2.7 legacy tools 'available to custom agents that explicitly list them in `tools`')", () => {
    const repo = env.makeRepo("agent-tools");
    const dir = join(repo, ".agents", "agents");
    const list =
      "tools:\n  - read_file\n  - grep_search\n  - list_dir\n  - run_command\n  - browser_subagent\n  - mcp_github_search\n";
    env.write(join(dir, "only.md"), agentFile("only", `excludeDefaultComponents: true\n${list}`));
    env.write(join(dir, "none.md"), agentFile("none", "excludeDefaultComponents: true\n"));
    env.write(
      join(dir, "extra.md"),
      agentFile("extra", `${list}mcpServers:\n  github: {}\nhooks: {}\ninheritMcp: false\n`),
    );
    const items = agents(repo).items;
    const only = named(items, "only");
    assert.deepEqual(only.tools, ["read", "grep", "ls", "bash"]);
    assert.deepEqual(only.unsupported, ["browser_subagent tool", "MCP tools"]);
    assert.deepEqual(named(items, "none").tools, []);
    const extra = named(items, "extra");
    assert.equal(extra.tools, undefined);
    assert.deepEqual(extra.unsupported, [
      "browser_subagent tool",
      "MCP tools",
      "mcpServers",
      "hooks",
    ]);
  });
});
