import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { AgentFile, Discovery, Harness } from "../../src/harnesses/types.ts";
import { createTestEnv, type TestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

async function withCodex(
  setup: (env: TestEnv) => void,
): Promise<{ found: Discovery<AgentFile>; env: TestEnv }> {
  const env = createTestEnv();
  const codex: Harness = await loadHarness("codex");
  try {
    setup(env);
    return { found: codex.agents(discoveryContext(env)), env };
  } finally {
    env.dispose();
  }
}

const role = (name: string | undefined, extra = "") =>
  `${name === undefined ? "" : `name = ${JSON.stringify(name)}\n`}description = "About ${name}"\ndeveloper_instructions = "Be ${name}."\n${extra}`;

const named = (found: Discovery<AgentFile>, name: string) =>
  found.items.find((agent) => agent.name === name);

const trusted = (env: TestEnv) =>
  `[projects.${JSON.stringify(env.repo)}]\ntrust_level = "trusted"\n`;

describe("Codex custom agents", () => {
  test("CX-35 CX-36: a standalone role file anywhere below CODEX_HOME/agents becomes an agent with its name, description and developer_instructions; files without the .toml extension are not roles (oracle: codex-rs/agent-roles/src/discovery.rs:27-33; agent_role_config.rs:73-79)", async () => {
    const { found, env } = await withCodex((env) => {
      env.write(join(env.codexHome, "agents", "review", "deep", "reviewer.toml"), role("reviewer"));
      env.write(join(env.codexHome, "agents", "notes.md"), role("notes"));
    });
    assert.deepEqual(
      found.items.map((agent) => agent.name),
      ["reviewer"],
    );
    const reviewer = named(found, "reviewer");
    assert.equal(reviewer?.description, "About reviewer");
    assert.equal(reviewer?.systemPrompt, "Be reviewer.");
    assert.equal(reviewer?.scope, "user");
    assert.equal(reviewer?.path, join(env.codexHome, "agents", "review", "deep", "reviewer.toml"));
    assert.equal(reviewer?.model, undefined);
    assert.equal(reviewer?.tools, undefined);
  });

  test("CX-35 CX-36: an [agents.<name>] table's relative config_file resolves against its config folder, the file may omit name and developer_instructions, its description wins, and the agents/ file it names is not loaded a second time (oracle: codex-rs/config/src/config_toml.rs:871-873; agent-roles/src/loader.rs:158-159, 298-301)", async () => {
    const { found, env } = await withCodex((env) => {
      env.write(
        join(env.codexHome, "config.toml"),
        '[agents.planner]\ndescription = "Table text"\nconfig_file = "./agents/plan.toml"\n\n[agents.helper]\ndescription = "Helps"\n',
      );
      env.write(
        join(env.codexHome, "agents", "plan.toml"),
        'description = "File text"\nmodel = "gpt-6-luna"\n',
      );
    });
    assert.deepEqual(
      found.items.map((agent) => agent.name),
      ["helper", "planner"],
    );
    const planner = named(found, "planner");
    assert.equal(planner?.description, "File text");
    assert.equal(planner?.path, join(env.codexHome, "agents", "plan.toml"));
    assert.equal(planner?.systemPrompt, "", "a declared role file needs no developer_instructions");
    assert.equal(named(found, "helper")?.path, join(env.codexHome, "config.toml"));
    assert.deepEqual(
      found.diagnostics,
      [],
      "control: plan.toml is not reported as a malformed role",
    );
  });

  test("CX-35: a project's .codex/agents loads only when Codex trusts the project, at project scope; otherwise an untrusted diagnostic names the folder (oracle: codex-rs/config/src/state.rs:1104-1106, disabled layers are skipped; state.rs:254)", async () => {
    const setup = (trust: boolean) => (env: TestEnv) => {
      env.write(join(env.repo, ".codex", "agents", "local.toml"), role("local"));
      env.write(join(env.codexHome, "agents", "mine.toml"), role("mine"));
      if (trust) env.write(join(env.codexHome, "config.toml"), trusted(env));
    };
    const open = await withCodex(setup(true));
    assert.equal(named(open.found, "local")?.scope, "project");
    const closed = await withCodex(setup(false));
    assert.ok(
      named(closed.found, "mine"),
      "control: the user agent loads in the untrusted project",
    );
    assert.equal(named(closed.found, "local"), undefined);
    assert.ok(
      closed.found.diagnostics.some(
        (item) =>
          item.kind === "untrusted" && item.path === join(closed.env.repo, ".codex", "agents"),
      ),
    );
  });

  test("CX-36: a standalone file without developer_instructions or without name, or with a blank description, is ignored with an invalid diagnostic (oracle: codex-rs/agent-roles/src/agent_role_config.rs:73-88, 124-128, 148-154)", async () => {
    const { found } = await withCodex((env) => {
      const dir = join(env.codexHome, "agents");
      env.write(join(dir, "good.toml"), role("good"));
      env.write(join(dir, "no-prompt.toml"), 'name = "silent"\ndescription = "x"\n');
      env.write(join(dir, "no-name.toml"), role(undefined));
      env.write(
        join(dir, "blank.toml"),
        'name = "blank"\ndescription = "  "\ndeveloper_instructions = "x"\n',
      );
    });
    assert.deepEqual(
      found.items.map((agent) => agent.name),
      ["good"],
    );
    assert.equal(found.diagnostics.filter((item) => item.kind === "invalid").length, 3);
  });

  test("CX-36: within a layer the first role of a name wins (tables before files, files in path order); a higher layer replaces a lower role and keeps the lower description it lacks (oracle: codex-rs/agent-roles/src/loader.rs:59-65, 100-111, 166-168)", async () => {
    const { found, env } = await withCodex((env) => {
      env.write(
        join(env.codexHome, "config.toml"),
        `${trusted(env)}\n[agents.tabled]\ndescription = "From the table"\n`,
      );
      const dir = join(env.codexHome, "agents");
      env.write(join(dir, "a.toml"), role("twin", 'model = "first"\n'));
      env.write(join(dir, "b.toml"), role("twin", 'model = "second"\n'));
      env.write(join(dir, "tabled.toml"), role("tabled"));
      env.write(join(dir, "shared.toml"), role("shared"));
      env.write(
        join(env.repo, ".codex", "config.toml"),
        '[agents.shared]\nconfig_file = "./shared.toml"\n',
      );
      env.write(
        join(env.repo, ".codex", "shared.toml"),
        'developer_instructions = "Project rules."\n',
      );
    });
    assert.equal(named(found, "twin")?.model?.written, "first");
    assert.equal(named(found, "tabled")?.description, "From the table");
    assert.equal(named(found, "tabled")?.path, join(env.codexHome, "config.toml"));
    const shared = named(found, "shared");
    assert.equal(shared?.systemPrompt, "Project rules.");
    assert.equal(shared?.description, "About shared");
    assert.equal(shared?.scope, "project");
  });

  test("CX-37 CX-41: model becomes an openai model, model_reasoning_effort a thinking level (none is off, ultra has none), features.shell_tool = false keeps only edit and write, applied settings Pi lacks are unsupported and settings Codex ignores are not (oracle: codex-rs/core/src/agent/role.rs:35-41, 90-96; protocol/src/openai_models.rs:165-175)", async () => {
    const { found } = await withCodex((env) => {
      const dir = join(env.codexHome, "agents");
      env.write(
        join(dir, "deep.toml"),
        role(
          "deep",
          'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "xhigh"\nmodel_verbosity = "low"\nsandbox_mode = "danger-full-access"\nnickname_candidates = ["Ada"]\n\n[features]\nshell_tool = false\napps = false\n',
        ),
      );
      env.write(join(dir, "quiet.toml"), role("quiet", 'model_reasoning_effort = "none"\n'));
      env.write(join(dir, "ultra.toml"), role("ultra", 'model_reasoning_effort = "ultra"\n'));
    });
    const deep = named(found, "deep");
    assert.deepEqual(deep?.model, {
      providers: ["openai", "openai-codex"],
      ids: ["gpt-6.2-sol"],
      written: "gpt-6.2-sol",
    });
    assert.equal(deep?.thinkingLevel, "xhigh");
    assert.deepEqual(deep?.tools, ["edit", "write"]);
    assert.deepEqual(deep?.unsupported, ["verbosity", "nickname candidates"]);
    assert.equal(named(found, "quiet")?.thinkingLevel, "off");
    assert.equal(named(found, "ultra")?.thinkingLevel, undefined);
    assert.deepEqual(named(found, "ultra")?.unsupported, ["reasoning effort ultra"]);
  });

  test("CX-37: agents.default_subagent_model and default_subagent_reasoning_effort apply to a role that sets neither (oracle: codex-rs/core/src/agent/child_config.rs:254-256, applied before the role)", async () => {
    const { found } = await withCodex((env) => {
      env.write(
        join(env.codexHome, "config.toml"),
        '[agents]\ndefault_subagent_model = "gpt-6-luna"\ndefault_subagent_reasoning_effort = "high"\n',
      );
      env.write(join(env.codexHome, "agents", "plain.toml"), role("plain"));
      env.write(
        join(env.codexHome, "agents", "own.toml"),
        role("own", 'model = "gpt-6.3-astra"\nmodel_reasoning_effort = "low"\n'),
      );
    });
    assert.equal(named(found, "plain")?.model?.written, "gpt-6-luna");
    assert.equal(named(found, "plain")?.thinkingLevel, "high");
    assert.equal(named(found, "own")?.model?.written, "gpt-6.3-astra");
    assert.equal(named(found, "own")?.thinkingLevel, "low");
  });

  test("CX-39: agents.enabled = false loads no agent unless features.multi_agent_v2 is on (oracle: codex-rs/core/src/config/mod.rs:1909-1917)", async () => {
    const run = (config: string) =>
      withCodex((env) => {
        env.write(join(env.codexHome, "config.toml"), config);
        env.write(join(env.codexHome, "agents", "solo.toml"), role("solo"));
      });
    const off = await run("[agents]\nenabled = false\n");
    assert.deepEqual(off.found.items, []);
    assert.ok(off.found.diagnostics.some((item) => item.kind === "disabled"));
    const v2 = await run("[agents]\nenabled = false\n\n[features]\nmulti_agent_v2 = true\n");
    assert.deepEqual(
      v2.found.items.map((agent) => agent.name),
      ["solo"],
    );
  });

  test("CX-40: a role whose file is a symlink is skipped, since Codex cannot spawn it (oracle: codex-rs/exec-server/src/regular_file.rs:40-42; core/src/agent/role.rs:141)", async () => {
    const { found } = await withCodex((env) => {
      const target = env.write(join(env.root, "elsewhere", "linked.toml"), role("linked"));
      env.write(join(env.codexHome, "agents", "real.toml"), role("real"));
      symlinkSync(target, join(env.codexHome, "agents", "linked.toml"));
    });
    assert.deepEqual(
      found.items.map((agent) => agent.name),
      ["real"],
    );
    assert.ok(
      found.diagnostics.some((item) => item.kind === "skipped" && item.subject === "linked"),
    );
  });

  test("CX-35: an agents path that cannot be read as a folder yields no Codex agent, where Codex would not load its configuration (oracle: codex-rs/agent-roles/src/discovery.rs:17-18)", async () => {
    const { found } = await withCodex((env) => {
      env.write(join(env.codexHome, "config.toml"), '[agents.helper]\ndescription = "Helps"\n');
      env.write(join(env.codexHome, "agents"), "not a folder\n");
    });
    assert.deepEqual(found.items, []);
    assert.ok(found.diagnostics.some((item) => item.kind === "invalid"));
  });

  test("CX-38: with no role files Codex's compiled-in default, explorer and worker roles are not returned (reason: they are not files and add nothing to a plain Pi subagent)", async () => {
    const { found } = await withCodex(() => {});
    assert.deepEqual(found.items, []);
  });
});
