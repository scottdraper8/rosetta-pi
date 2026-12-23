import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Harness, HookHandler } from "../../src/harnesses/types.ts";
import { type CodexGroup, writeCodexUserHooks } from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import {
  binding,
  discoveryContext,
  eventData,
  loadHarness,
  namedView,
} from "../support/harness.ts";
import { repoRoot } from "../support/source.ts";

interface Vectors {
  tool: { matcher: string | null; name: string; matches: boolean; source: string }[];
  ignored: { event: string; matcher: string; source: string }[];
  sessionEnd: { matcher: string; matches: boolean; source: string }[];
}

const vectors = JSON.parse(
  readFileSync(join(repoRoot, "tests/fixtures/upstream/codex/matcher-vectors.json"), "utf8"),
) as Vectors;

const env = createTestEnv();
after(() => env.dispose());
let codex: Harness;
const byCommand = new Map<string, HookHandler>();

const command = (kind: string, index: number) => `/bin/true ${kind}-${index}`;

before(async () => {
  codex = await loadHarness("codex");
  const groups: Record<string, CodexGroup[]> = { PreToolUse: [], SessionEnd: [] };
  vectors.tool.forEach((v, i) => {
    groups.PreToolUse?.push({
      ...(v.matcher === null ? {} : { matcher: v.matcher }),
      hooks: [{ command: command("tool", i) }],
    });
  });
  vectors.ignored.forEach((v, i) => {
    groups[v.event] = [
      ...(groups[v.event] ?? []),
      { matcher: v.matcher, hooks: [{ command: command("ignored", i) }] },
    ];
  });
  vectors.sessionEnd.forEach((v, i) => {
    groups.SessionEnd?.push({ matcher: v.matcher, hooks: [{ command: command("end", i) }] });
  });
  writeCodexUserHooks(env, groups);
  for (const handler of codex.hooks.discover(discoveryContext(env)).handlers) {
    byCommand.set(handler.command, handler);
  }
});

const handler = (kind: string, index: number): HookHandler => {
  const found = byCommand.get(command(kind, index));
  assert.ok(found, `precondition: handler ${command(kind, index)} discovered`);
  return found;
};

test("CX-12: Codex tool matchers select exactly as Codex's own matcher tests require: exact names split on | only, otherwise an unanchored regex, no trimming or comma lists (oracle: openai/codex@def35dcf codex-rs/hooks/src/events/common.rs:207-313, engine/matcher.rs:13-22)", () => {
  const pre = binding(codex, "PreToolUse");
  vectors.tool.forEach((v, i) => {
    const view = namedView(v.name);
    const data = eventData(env, {
      moment: "tool_call",
      tool: {
        call: {
          name: v.name,
          callId: "c",
          parentCallId: undefined,
          input: {},
          mcp: undefined,
          pathExisted: undefined,
        },
      },
    });
    assert.equal(
      codex.hooks.selects(handler("tool", i), pre, data, view),
      v.matches,
      `${JSON.stringify(v.matcher)} vs ${v.name} (${v.source})`,
    );
  });
});

test("CX-12 X-30@codex: UserPromptSubmit and Stop ignore their matchers (oracle: codex-rs/hooks/src/events/common.rs:321-334)", () => {
  vectors.ignored.forEach((v, i) => {
    const moment = v.event === "Stop" ? "settle" : "prompt";
    const data = eventData(env, {
      moment,
      prompt: { id: "p", index: 0, text: "goodbye", streaming: undefined },
      ...(moment === "settle"
        ? {
            settle: { outcome: "completed" as const, lastAssistantText: "x", error: undefined },
            stop: { active: false, count: 0 },
          }
        : {}),
    });
    assert.equal(
      codex.hooks.selects(handler("ignored", i), binding(codex, v.event), data, undefined),
      true,
      v.source,
    );
  });
});

test("X-30@codex X-27@codex: a SessionEnd matcher is tested against other, whatever Pi's shutdown reason (oracle: codex-rs/hooks/src/events/session_end.rs:24)", () => {
  vectors.sessionEnd.forEach((v, i) => {
    for (const reason of ["quit", "reload", "new"] as const) {
      const data = eventData(env, { moment: "session_end", sessionEnd: { reason } });
      assert.equal(
        codex.hooks.selects(handler("end", i), binding(codex, "SessionEnd"), data, undefined),
        v.matches,
        `${v.matcher} at ${reason}`,
      );
    }
  });
});
