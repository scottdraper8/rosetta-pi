import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestEnv } from "../support/env.ts";
import { grokHookFile } from "../support/files.ts";
import {
  binding,
  discoveryContext,
  handlersByCommand,
  loadHarness,
  piCall,
  toolCallData,
  viewsOf,
} from "../support/harness.ts";

test("GK-11: a Grok matcher LS selects Pi's ls and find (list_dir) and a matcher List does not (oracle: Grok 1.0.116 user guide, Tool Name Aliases, '`Glob` and `LS` → `list_dir`', and the alias table strings, which name no List)", async () => {
  const env = createTestEnv();
  try {
    const grok = await loadHarness("grok");
    grokHookFile(env, "aliases", {
      PreToolUse: [
        { matcher: "LS", hooks: [{ command: "/bin/true ls" }] },
        { matcher: "List", hooks: [{ command: "/bin/true list" }] },
      ],
    });
    const handlers = handlersByCommand(grok, discoveryContext(env));
    const ls = handlers.get("/bin/true ls");
    const list = handlers.get("/bin/true list");
    assert.ok(ls && list, "precondition: both handlers discovered");
    const pre = binding(grok, "PreToolUse");
    for (const call of [piCall("ls", { path: "." }), piCall("find", { pattern: "*.ts" })]) {
      const view = viewsOf(grok, env, call)[0];
      assert.equal(view?.name, "list_dir", `precondition: Pi's ${call.name} is Grok's list_dir`);
      const data = toolCallData(env, call);
      assert.ok(grok.hooks.selects(ls, pre, data, view), `control: LS selects Pi's ${call.name}`);
      assert.equal(grok.hooks.selects(list, pre, data, view), false, `List vs Pi's ${call.name}`);
    }
  } finally {
    env.dispose();
  }
});
