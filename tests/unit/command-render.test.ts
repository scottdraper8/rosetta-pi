import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { CommandContext, HarnessId } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat } from "../support/files.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

/** A literal `${`, built so placeholders in plain strings are not mistaken for template slots. */
const BRACE = "$" + "{";
const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);

const context: CommandContext = { sessionId: "s-1", cwd: env.repo, launchCwd: env.repo };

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
