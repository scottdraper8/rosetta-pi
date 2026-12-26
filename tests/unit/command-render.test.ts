import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { CommandContext, HarnessId } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat } from "../support/files.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

const BRACE = "$" + "{";
const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const context: CommandContext = {
  sessionId: "s-1",
  cwd: env.repo,
  launchCwd: env.repo,
  hasUI: false,
  confirm: async () => false,
};

async function render(id: HarnessId, file: string, name: string, args: string): Promise<string> {
  const harness = await loadHarness(id);
  const command = harness.commands(discoveryContext(env)).items.find((c) => c.path === file);
  assert.ok(command, `precondition: ${id} reports ${file}`);
  assert.equal(command.name, name);
  assert.ok(command.render, `${id} must render its own argument syntax`);
  return command.render(args, context);
}

test("X-10@claude: Claude substitutes $ARGUMENTS, 0-based $N and $ARGUMENTS[N] (oracle: Claude skills docs, Available string substitutions)", async () => {
  const file = env.write(
    join(env.home, ".claude", "commands", "args.md"),
    "first=$0 second=$1 all=$ARGUMENTS indexed=$ARGUMENTS[1]\n",
  );
  const text = await render("claude", file, "args", "alpha beta");
  assert.equal(text.trim(), "first=alpha second=beta all=alpha beta indexed=beta");
});

test("X-10@claude: with no placeholder Claude appends the arguments as ARGUMENTS: <value> (oracle: Claude skills docs, Available string substitutions)", async () => {
  const file = env.write(join(env.home, ".claude", "commands", "plain.md"), "Review the diff.\n");
  const text = await render("claude", file, "plain", "carefully");
  assert.ok(text.includes("Review the diff."));
  assert.ok(text.includes("ARGUMENTS: carefully"), text);
});

test("X-10@grok: Grok substitutes $ARGUMENTS, its braced form, $ARGUMENTS[N] and 0-based $N, and leaves a braced index literal (oracle: Grok 1.0.116 user guide, Arguments and Variables)", async () => {
  const file = env.write(
    join(env.grokHome, "commands", "args.md"),
    `first=$0 all=$ARGUMENTS braced=${BRACE}ARGUMENTS} indexed=$ARGUMENTS[1] literal=${BRACE}1}\n`,
  );
  const text = await render("grok", file, "args", "fix build");
  assert.equal(
    text.trim(),
    `first=fix all=fix build braced=fix build indexed=build literal=${BRACE}1}`,
  );
});

test("X-10@grok: with no placeholder Grok appends **ARGUMENTS:** <args> (oracle: Grok 1.0.116 user guide, Arguments and Variables)", async () => {
  const file = env.write(join(env.grokHome, "commands", "plain.md"), "Ship it.\n");
  const text = await render("grok", file, "plain", "fix the build");
  assert.ok(text.includes("Ship it."));
  assert.ok(text.includes("**ARGUMENTS:** fix the build"), text);
});

async function claudeCommand(name: string, body: string, settings?: Record<string, unknown>) {
  const file = env.write(join(env.home, ".claude", "commands", `${name}.md`), body);
  env.write(join(env.home, ".claude", "settings.json"), JSON.stringify(settings ?? {}));
  const harness = await loadHarness("claude");
  const command = harness.commands(discoveryContext(env)).items.find((c) => c.path === file);
  assert.ok(command?.render, `precondition: Claude reports /${name}`);
  const render = command.render;
  return async (args: string, ctx: CommandContext) => render(args, ctx);
}

const asked: string[] = [];
const withUi = (answer: boolean): CommandContext => ({
  ...context,
  hasUI: true,
  confirm: async (_title, message) => {
    asked.push(message);
    return answer;
  },
});

test("X-10@claude: a !`command` that the command's allowed-tools allows runs in the working directory, and its output replaces the placeholder without a prompt (oracle: Claude skills docs, Inject dynamic context; Permission checks on injected commands)", async () => {
  const render = await claudeCommand(
    "inject",
    "---\nallowed-tools: Bash(echo *) Bash(pwd)\n---\nsays: !`echo injected-out`\nwhere: !`pwd`\nKEY=!`echo never`\n",
  );
  asked.length = 0;
  const text = await render("", withUi(false));
  assert.match(text, /says: injected-out/);
  assert.ok(text.includes(`where: ${env.repo}`), text);
  assert.ok(text.includes("KEY=!`echo never`"), "a ! after another character stays literal");
  assert.equal(asked.length, 0, "an allowed command is not put to the user");
});

test("X-10@claude: a !`command` that nothing allows aborts the invocation without UI, and runs once the user confirms it (oracle: Claude skills docs, Permission checks on injected commands)", async () => {
  const render = await claudeCommand("unasked", "out: !`echo confirmed-out`\n");
  await assert.rejects(render("", context), /Shell command permission check failed for pattern/);
  asked.length = 0;
  assert.match(await render("", withUi(true)), /out: confirmed-out/);
  assert.equal(asked.length, 1);
  await assert.rejects(render("", withUi(false)), /permission check failed/);
});

test("X-10@claude: a settings deny rule aborts an injected command that allowed-tools allows, and disableSkillShellExecution replaces each with the policy text (oracle: Claude skills docs, Permission checks on injected commands; Inject dynamic context)", async () => {
  const body = "---\nallowed-tools: Bash(echo *)\n---\nout: !`echo denied-out`\n";
  const denied = await claudeCommand("denied", body, { permissions: { deny: ["Bash(echo *)"] } });
  await assert.rejects(denied("", context), /permission check failed/);
  const disabled = await claudeCommand("disabled", body, { disableSkillShellExecution: true });
  const text = await disabled("", context);
  assert.ok(text.includes("out: [shell command execution disabled by policy]"), text);
});

test("X-10@claude: an injected command that fails aborts the invocation with its output, while grep's exit 1 is a normal result (oracle: Claude skills docs, When an injected command fails; tools reference, exit code 1)", async () => {
  const failing = await claudeCommand(
    "failing",
    "---\nallowed-tools: Bash\n---\nx: !`echo fail-out; exit 3`\n",
  );
  await assert.rejects(failing("", context), /Shell command failed for pattern.*fail-out/s);
  const search = await claudeCommand(
    "search",
    "---\nallowed-tools: Bash\n---\nx: !`grep nothing-here /dev/null`\nafter\n",
  );
  assert.match(await search("", context), /x: \nafter|x:\s*\nafter/);
});
