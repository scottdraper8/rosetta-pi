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

test("GK-11: Grok matchers LS and List select Pi's ls and find (list_dir) and a matcher Read does not (oracle: Grok 2.0.30 user guide, Tool Name Aliases, '`List` → `list_dir`')", async () => {
  const env = createTestEnv();
  try {
    const grok = await loadHarness("grok");
    grokHookFile(env, "aliases", {
      PreToolUse: [
        { matcher: "LS", hooks: [{ command: "/bin/true ls" }] },
        { matcher: "List", hooks: [{ command: "/bin/true list" }] },
        { matcher: "Read", hooks: [{ command: "/bin/true read" }] },
      ],
    });
    const handlers = handlersByCommand(grok, discoveryContext(env));
    const ls = handlers.get("/bin/true ls");
    const list = handlers.get("/bin/true list");
    const read = handlers.get("/bin/true read");
    assert.ok(ls && list && read, "precondition: every handler discovered");
    const pre = binding(grok, "PreToolUse");
    for (const call of [piCall("ls", { path: "." }), piCall("find", { pattern: "*.ts" })]) {
      const view = viewsOf(grok, env, call)[0];
      assert.equal(view?.name, "list_dir", `precondition: Pi's ${call.name} is Grok's list_dir`);
      const data = toolCallData(env, call);
      assert.ok(grok.hooks.selects(ls, pre, data, view), `control: LS selects Pi's ${call.name}`);
      assert.ok(grok.hooks.selects(list, pre, data, view), `List selects Pi's ${call.name}`);
      assert.equal(grok.hooks.selects(read, pre, data, view), false, `Read vs Pi's ${call.name}`);
    }
  } finally {
    env.dispose();
  }
});
