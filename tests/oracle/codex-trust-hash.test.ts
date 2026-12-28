import assert from "node:assert/strict";
import { after, test } from "node:test";
import { codexCapture, placeholders } from "../support/captures.ts";
import { type CodexHook, codexHookHash } from "../support/codex.ts";
import { layOut } from "../support/codex-replay.ts";
import {
  binding,
  discoveryContext,
  eventData,
  execResult,
  loadHarness,
} from "../support/harness.ts";

const capture = codexCapture("trust-hashes");
const laid = layOut(capture, { verbatim: true });
after(() => laid.env.dispose());

const listed = capture.hookList?.after.hooks ?? [];
const snake = (event: string) =>
  event.replace(/[A-Z]/g, (c, i) => (i ? "_" : "") + c.toLowerCase());

/** Each listed hook's definition, found from its key in the captured hook files. */
function definitions() {
  const found = new Map<string, { event: string; matcher: string | undefined; hook: CodexHook }>();
  for (const [location, events] of Object.entries(capture.hookFiles)) {
    const file = location.replace(/^home\//, "<codex-home>/").replace(/^project\//, "<project>/");
    for (const [event, groups] of Object.entries(events))
      groups.forEach((group, groupIndex) => {
        group.hooks.forEach(({ type: _type, ...hook }, handlerIndex) => {
          found.set(`${file}:${snake(event)}:${groupIndex}:${handlerIndex}`, {
            event,
            matcher: group.matcher,
            hook: hook as unknown as CodexHook,
          });
        });
      });
  }
  return found;
}

test("X-11@codex CX-26: the test port of Codex's hook hash gives the currentHash Codex lists for every hook of every event, with matchers, timeouts, clamped timeouts, status messages, async, onFailure, workspace roots, context limits, non-ASCII and quoted commands, from hooks.json, config.toml and a project layer (oracle: codex 0.180.0 capture trust-hashes)", () => {
  const defined = definitions();
  assert.equal(listed.length, defined.size);
  for (const entry of listed) {
    const definition = defined.get(entry.key);
    assert.ok(definition, entry.key);
    assert.equal(
      codexHookHash(definition.event, definition.matcher, definition.hook),
      entry.currentHash,
      entry.key,
    );
  }
});

test("X-11@codex CX-26: under the [hooks.state] trusted_hash values Codex wrote, rosetta finds every listed hook trusted and runs each one on an event Pi has (oracle: codex 0.180.0 capture trust-hashes)", async () => {
  const codex = await loadHarness("codex");
  const discovery = codex.hooks.discover(discoveryContext(laid.env));
  const keys = (values: Iterable<string>) => [...values].sort();
  const unbound = ["permissionRequest", "subagentStart", "subagentStop"];
  assert.deepEqual(
    keys(discovery.handlers.map((handler) => handler.name)),
    keys(
      listed
        .filter((entry) => !unbound.includes(entry.eventName))
        .map((entry) => placeholders(entry.key, laid.pairs) as string),
    ),
  );
  assert.deepEqual(
    discovery.diagnostics.filter((item) => item.kind === "untrusted" || item.kind === "disabled"),
    [],
  );
});

test("X-29@codex: a Stop continuation names the handler by Codex's displayOrder, which counts every listed hook by source file, then event enum order, then group and handler (oracle: codex 0.180.0 capture trust-hashes)", async () => {
  const codex = await loadHarness("codex");
  const discovery = codex.hooks.discover(discoveryContext(laid.env));
  const stop = listed.find((entry) => entry.eventName === "stop");
  const handler = discovery.handlers.find((item) => item.nativeEvent === "Stop");
  assert.ok(stop && handler);
  const outcome = codex.hooks.parse(
    handler,
    binding(codex, "Stop"),
    eventData(laid.env),
    undefined,
    execResult({ stdout: JSON.stringify({ decision: "block", reason: "again" }) }),
  );
  const source = placeholders(stop.sourcePath, laid.pairs) as string;
  assert.equal(
    outcome.continueWith,
    `<hook_prompt hook_run_id="stop:${stop.displayOrder}:${source}">again</hook_prompt>`,
  );
});

test("CX-20 X-22@codex: rosetta gives each hook the timeout Codex lists for it: 600 seconds by default, the declared value otherwise, and SessionEnd and Interrupt clamped to 1..3 seconds with a 1 second default (oracle: codex 0.180.0 capture trust-hashes)", async () => {
  const codex = await loadHarness("codex");
  const discovery = codex.hooks.discover(discoveryContext(laid.env));
  for (const entry of listed) {
    const handler = discovery.handlers.find(
      (item) => item.name === placeholders(entry.key, laid.pairs),
    );
    if (handler) assert.equal(handler.timeoutMs, Number(entry.timeoutSec) * 1000, entry.key);
  }
  assert.ok(discovery.handlers.some((item) => item.nativeEvent === "Interrupt"));
});
