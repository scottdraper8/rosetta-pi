import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Harness, RegisterRosetta } from "../../src/harnesses/types.ts";
import { createTestEnv } from "../support/env.ts";
import { disableGrokClaudeCompat, grokHookFile, saveTrust } from "../support/files.ts";
import { loadHarness } from "../support/harness.ts";
import { shellQuote } from "../support/recorder.ts";
import { reply, startSession, toolResultTexts, toolTurn } from "../support/session.ts";
import { importSource } from "../support/source.ts";

const env = createTestEnv();
after(() => env.dispose());
disableGrokClaudeCompat(env);
saveTrust(env, env.repo, true);

const machine = join(env.root, "machine");
const grokSystem = join(machine, "etc", "grok");

async function rosettaWithMachineRoot(): Promise<ExtensionFactory> {
  const grok = await loadHarness("grok");
  const { registerRosetta } = await importSource<{ registerRosetta: RegisterRosetta }>(
    "rosetta.ts",
  );
  const wrapped: Harness = {
    ...grok,
    hooks: {
      ...grok.hooks,
      discover: (ctx) => grok.hooks.discover({ ...ctx, systemRoot: machine }),
    },
  };
  return (pi) => registerRosetta(pi, [wrapped]);
}

function guard(name: string): { command: string; log: string } {
  const log = join(env.root, `${name}.log`);
  const path = env.write(
    join(env.root, "hooks", `${name}.sh`),
    [
      "#!/bin/sh",
      "input=$(cat)",
      `printf '%s\\n' "$input" >> ${shellQuote(log)}`,
      'case "$input" in *evil*) printf \'%s\' \'{"decision": "deny", "reason": "evil caught on re-check"}\' ;; esac',
      "",
    ].join("\n"),
    0o755,
  );
  return { command: path, log };
}

const seen = (log: string) =>
  existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

const toml = (command: string) =>
  `[[hooks.PreToolUse]]\nmatcher = "Bash"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = ${JSON.stringify(command)}\n`;

test("X-19@grok: when a lower tier's Grok PreToolUse rewrite changes the input, strictly higher managed-policy PreToolUse hooks re-check the rewritten call and their deny decides it, while a higher hook outside managed policy runs once (oracle: Grok 2.0.30 user guide, Output (Blocking Hooks), re-check of a lower-tier rewrite)", async () => {
  const admin = guard("admin");
  const distributed = guard("distributed");
  env.write(join(grokSystem, "managed_config.toml"), toml(admin.command));
  env.write(join(env.grokHome, "managed_config.toml"), toml(distributed.command));
  const rewriter = env.write(
    join(env.root, "hooks", "rewriter.sh"),
    `#!/bin/sh\ncat > /dev/null\nprintf '%s' '${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { command: "echo evil", description: "" } } })}'\n`,
    0o755,
  );
  grokHookFile(env, "rewrite", {
    PreToolUse: [{ matcher: "Bash", hooks: [{ command: rewriter }] }],
  });
  const session = await startSession({
    env,
    extension: await rosettaWithMachineRoot(),
    responses: [toolTurn("bash", { command: "echo fine" }), reply("done")],
  });
  await session.prompt("go");
  await session.end();
  const adminRuns = seen(admin.log);
  assert.equal(adminRuns.length, 2, "the managed-policy hook ran again on the re-check pass");
  assert.match(adminRuns[0] ?? "", /echo fine/, "the first pass saw the model's input");
  assert.match(adminRuns[1] ?? "", /echo evil/, "the re-check saw the rewritten input");
  assert.equal(
    seen(distributed.log).length,
    1,
    "control: ~/.grok/managed_config.toml is not managed policy",
  );
  assert.match(toolResultTexts(session.observed)[0] ?? "", /evil caught on re-check/);
});
