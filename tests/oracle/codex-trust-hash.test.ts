import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { parse as parseToml } from "smol-toml";
import type { Diagnostic, Harness, HookDiscovery } from "../../src/harnesses/types.ts";
import {
  type CodexCommandHook,
  type CodexGroup,
  type CodexHookState,
  codexHookHash,
  codexHookKey,
  versionForToml,
  writeCodexUserHooks,
} from "../support/codex.ts";
import { createTestEnv } from "../support/env.ts";
import { discoveryContext, loadHarness } from "../support/harness.ts";

test("X-11@codex CX-26: the test port of version_for_toml reproduces Codex's fingerprint vector for both key orders (oracle: config/src/fingerprint_tests.rs:6-26)", () => {
  const expected = "sha256:a5e4c8fbdbc75d185b0f2b5291bfb2de10e8c523d6c89248876fd78a97c83176";
  for (const input of [
    'rows = [{ z = 2, a = 1 }, { z = 4, a = 3 }]\n[nested]\nz = "text"\na = true\n',
    'rows = [{ a = 1, z = 2 }, { a = 3, z = 4 }]\n[nested]\na = true\nz = "text"\n',
  ]) {
    assert.equal(versionForToml(parseToml(input)), expected);
  }
});

interface Case {
  title: string;
  event: string;
  matcher?: string;
  /** What hooks.json declares. */
  declared: CodexCommandHook;
  /** The declaration whose hash config.toml trusts, when it differs from `declared`. */
  trustedAs?: CodexCommandHook;
  /** The matcher of the trusted declaration, when it differs from `matcher`. */
  trustedMatcher?: string;
  enabled?: boolean;
  trusted?: boolean;
  expect: "runs" | "untrusted" | "disabled";
}

const CASES: Case[] = [
  {
    title: "exact trusted hash",
    event: "PreToolUse",
    matcher: "Bash",
    declared: { command: "/bin/true exact" },
    expect: "runs",
  },
  {
    title: "timeout 600 equals the default",
    event: "PreToolUse",
    declared: { command: "/bin/true timeout", timeout: 600 },
    trustedAs: { command: "/bin/true timeout" },
    expect: "runs",
  },
  {
    title: "SessionEnd timeout 10 clamps to 3",
    event: "SessionEnd",
    declared: { command: "/bin/true clamp", timeout: 10 },
    trustedAs: { command: "/bin/true clamp", timeout: 3 },
    expect: "runs",
  },
  {
    title: "includeWorkspaceRoots false equals absent",
    event: "PreToolUse",
    declared: { command: "/bin/true roots-false", includeWorkspaceRoots: false },
    trustedAs: { command: "/bin/true roots-false" },
    expect: "runs",
  },
  {
    title: "includeWorkspaceRoots true changes the hash",
    event: "PreToolUse",
    declared: { command: "/bin/true roots-true", includeWorkspaceRoots: true },
    trustedAs: { command: "/bin/true roots-true" },
    expect: "untrusted",
  },
  {
    title: "onFailure block changes the hash",
    event: "PreToolUse",
    declared: { command: "/bin/true block", onFailure: "block" },
    trustedAs: { command: "/bin/true block" },
    expect: "untrusted",
  },
  {
    title: "additionalContextLimit 2500 equals absent",
    event: "PreToolUse",
    declared: { command: "/bin/true limit-default", additionalContextLimit: 2500 },
    trustedAs: { command: "/bin/true limit-default" },
    expect: "runs",
  },
  {
    title: "additionalContextLimit 20000 changes the hash",
    event: "PreToolUse",
    declared: { command: "/bin/true limit-custom", additionalContextLimit: 20000 },
    trustedAs: { command: "/bin/true limit-custom" },
    expect: "untrusted",
  },
  {
    title: "Stop drops additionalContextLimit: trusted as written",
    event: "Stop",
    declared: { command: "/bin/true stop-limit-as-written", additionalContextLimit: 4096 },
    expect: "runs",
  },
  {
    title: "Stop drops additionalContextLimit: trusted without it",
    event: "Stop",
    declared: { command: "/bin/true stop-limit-absent", additionalContextLimit: 4096 },
    trustedAs: { command: "/bin/true stop-limit-absent" },
    expect: "runs",
  },
  {
    title: "matcher is part of the identity",
    event: "PreToolUse",
    matcher: "Bash",
    declared: { command: "/bin/true matcher" },
    trustedMatcher: "Read",
    expect: "untrusted",
  },
  {
    title: "no trusted_hash",
    event: "PreToolUse",
    declared: { command: "/bin/true none" },
    trusted: false,
    expect: "untrusted",
  },
  {
    title: "enabled = false with a matching hash",
    event: "PreToolUse",
    declared: { command: "/bin/true disabled" },
    enabled: false,
    expect: "disabled",
  },
];

describe("Codex hook discovery against the ported trust hash", () => {
  const env = createTestEnv();
  after(() => env.dispose());
  let codex: Harness;
  let discovery: HookDiscovery;
  const keys = new Map<string, string>();

  before(async () => {
    codex = await loadHarness("codex");
    const events: Record<string, CodexGroup[]> = {};
    const states = new Map<string, CodexHookState>();
    const groupOf = new Map<string, number>();
    for (const c of CASES) {
      const groups = events[c.event] ?? [];
      events[c.event] = groups;
      groupOf.set(c.declared.command, groups.length);
      const hash =
        c.trustedAs || c.trustedMatcher
          ? codexHookHash(c.event, c.trustedMatcher ?? c.matcher, c.trustedAs ?? c.declared)
          : undefined;
      states.set(`${c.event}:${groups.length}`, {
        ...(c.trusted === false ? { trusted: false } : {}),
        ...(c.enabled === undefined ? {} : { enabled: c.enabled }),
        ...(hash === undefined ? {} : { hash }),
      });
      groups.push({ ...(c.matcher ? { matcher: c.matcher } : {}), hooks: [c.declared] });
    }
    const source = writeCodexUserHooks(
      env,
      events,
      (event, group) => states.get(`${event}:${group}`) ?? {},
    );
    for (const c of CASES) {
      keys.set(
        c.declared.command,
        codexHookKey(source, c.event, groupOf.get(c.declared.command) ?? -1, 0),
      );
    }
    discovery = codex.hooks.discover(discoveryContext(env));
  });

  const mentions = (d: Diagnostic, command: string) =>
    [d.subject, d.message].some(
      (text) => text?.includes(command) || text?.includes(keys.get(command) ?? "\0"),
    );

  for (const c of CASES) {
    test(`X-11@codex CX-26: ${c.title}: ${c.expect} (oracle: hooks/src/engine/discovery.rs normalize_command_hook, normalize_additional_context_limit, hook_hash, hook_trust_status and their relational tests)`, () => {
      const runs = discovery.handlers.some((h) => h.command === c.declared.command);
      assert.equal(runs, c.expect === "runs", JSON.stringify(discovery.diagnostics));
      if (c.expect !== "runs") {
        const diagnostic = discovery.diagnostics.find(
          (d) => d.harness === "codex" && mentions(d, c.declared.command),
        );
        assert.equal(diagnostic?.kind, c.expect, JSON.stringify(discovery.diagnostics));
      }
    });
  }
});
