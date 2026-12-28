import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Harness, HookHandler } from "../../src/harnesses/types.ts";
import { writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { claudeSettings, grokHookFile } from "../support/files.ts";
import { binding, discoveryContext, handlersByCommand, loadHarness } from "../support/harness.ts";

const env = createTestEnv();
after(() => env.dispose());

function deadlineMs(harness: Harness, handler: HookHandler): number | undefined {
  const budget = harness.hooks.policy(binding(harness, handler.nativeEvent), {
    handlers: [handler],
    env: process.env,
  }).budgetMs;
  const own = handler.timeoutMs;
  if (budget === undefined) return own;
  if (own === undefined) return budget;
  return Math.min(own, budget);
}

describe("Codex timeouts", () => {
  let codex: Harness;
  let handlers: Map<string, HookHandler>;
  before(async () => {
    codex = await loadHarness("codex");
    writeCodexUserHooks(env, {
      PreToolUse: [
        { hooks: [{ command: "/bin/true cx-default" }] },
        { hooks: [{ command: "/bin/true cx-zero", timeout: 0 }] },
      ],
      SessionEnd: [
        { hooks: [{ command: "/bin/true cx-end-default" }] },
        { hooks: [{ command: "/bin/true cx-end-long", timeout: 10 }] },
      ],
    });
    handlers = handlersByCommand(codex, discoveryContext(env));
  });

  const timeout = (command: string) => {
    const handler = handlers.get(command);
    assert.ok(handler, `precondition: ${command} discovered`);
    return handler.timeoutMs;
  };

  test("CX-20: the default is 600 s with a 1 s minimum (oracle: codex-rs/hooks/src/engine/discovery.rs:1095)", () => {
    assert.equal(timeout("/bin/true cx-default"), 600_000);
    assert.equal(timeout("/bin/true cx-zero"), 1_000);
  });

  test("CX-20 X-22@codex: SessionEnd defaults to 1 s and is clamped to 3 s (oracle: discovery.rs:1081-1093; events/session_end.rs:20-23)", () => {
    assert.equal(timeout("/bin/true cx-end-default"), 1_000);
    assert.equal(timeout("/bin/true cx-end-long"), 3_000);
  });
});

describe("Claude timeouts", () => {
  let claude: Harness;
  let handlers: Map<string, HookHandler>;
  before(async () => {
    claude = await loadHarness("claude");
    claudeSettings(env, join(env.home, ".claude", "settings.json"), {
      PreToolUse: [{ hooks: [{ command: "/bin/true cc-default" }] }],
      UserPromptSubmit: [{ hooks: [{ command: "/bin/true cc-prompt" }] }],
      SessionEnd: [{ hooks: [{ command: "/bin/true cc-end" }] }],
    });
    handlers = handlersByCommand(claude, discoveryContext(env));
  });

  const handler = (command: string) => {
    const found = handlers.get(command);
    assert.ok(found, `precondition: ${command} discovered`);
    return found;
  };

  test("CC-43: command hooks default to 600 s and UserPromptSubmit to 30 s (oracle: Claude hooks docs, Timeouts)", () => {
    assert.equal(handler("/bin/true cc-default").timeoutMs, 600_000);
    assert.equal(handler("/bin/true cc-prompt").timeoutMs, 30_000);
  });

  test("CC-43 X-22@claude: SessionEnd hooks get 1.5 s by default (oracle: Claude hooks docs, SessionEnd)", () => {
    assert.equal(deadlineMs(claude, handler("/bin/true cc-end")), 1_500);
  });
});

describe("Grok timeouts", () => {
  let grok: Harness;
  let handlers: Map<string, HookHandler>;
  before(async () => {
    grok = await loadHarness("grok");
    grokHookFile(env, "timeouts", {
      PreToolUse: [
        { hooks: [{ command: "/bin/true gk-default" }] },
        { hooks: [{ command: "/bin/true gk-fraction", timeout: 1.5 }] },
        { hooks: [{ command: "/bin/true gk-zero", timeout: 0 }] },
      ],
      PostToolUse: [{ hooks: [{ command: "/bin/true gk-post" }] }],
      PostToolUseFailure: [{ hooks: [{ command: "/bin/true gk-post-failure" }] }],
      Stop: [{ hooks: [{ command: "/bin/true gk-stop" }] }],
      UserPromptSubmit: [{ hooks: [{ command: "/bin/true gk-prompt" }] }],
      SessionEnd: [{ hooks: [{ command: "/bin/true gk-end" }] }],
    });
    handlers = handlersByCommand(grok, discoveryContext(env));
  });

  const handler = (command: string) => {
    const found = handlers.get(command);
    assert.ok(found, `precondition: ${command} discovered`);
    return found;
  };

  test("GK-24: defaults are 5 s, 600 s for Stop, PostToolUse and PostToolUseFailure, and 30 s for UserPromptSubmit (oracle: Grok 2.0.30 user guide, Key Fields, PostToolUse Output, 'The hook inherits the 600-second gate default', and UserPromptSubmit Decision Control, 'The default timeout for this event is 30 seconds')", () => {
    assert.equal(handler("/bin/true gk-default").timeoutMs, 5_000);
    assert.equal(handler("/bin/true gk-post").timeoutMs, 600_000);
    assert.equal(handler("/bin/true gk-post-failure").timeoutMs, 600_000);
    assert.equal(handler("/bin/true gk-stop").timeoutMs, 600_000);
    assert.equal(handler("/bin/true gk-prompt").timeoutMs, 30_000);
  });

  test("GK-24: fractional seconds are accepted and 0 keeps the default (oracle: Grok 2.0.30 user guide, Key Fields, 'any non-negative number such as `1.5`' and 'A `timeout` of `0` keeps the default.')", () => {
    assert.equal(handler("/bin/true gk-fraction").timeoutMs, 1_500);
    assert.equal(handler("/bin/true gk-zero").timeoutMs, 5_000);
  });

  test("X-22@grok: SessionEnd hooks get 1.5 s by default (oracle: Grok 2.0.30 user guide, Stop Decision Control, each `SessionEnd` hook's own timeout, 'default 1.5s')", () => {
    assert.equal(deadlineMs(grok, handler("/bin/true gk-end")), 1_500);
  });
});
