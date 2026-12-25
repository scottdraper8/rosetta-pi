import type {
  Harness,
  HarnessId,
  HookDiscoveryContext,
  Parsers,
} from "../../src/harnesses/types.ts";

export interface Expectation {
  file: string;
  title: string;
}

export interface Needle {
  kind: "needle";
  file: string;
  find: string;
  replace: string;
}

export interface Wrap {
  kind: "wrap";
  harnesses: readonly HarnessId[] | "all";
}

export interface Mutant {
  name: string;
  claims: readonly string[];
  change: Needle | Wrap;
  mustFail: readonly Expectation[];
}

const ALL_HARNESSES: readonly HarnessId[] = ["claude", "codex", "grok", "antigravity"];

export const mutants: readonly Mutant[] = [
  {
    name: "nested-agents-on-write",
    claims: ["CC-4"],
    change: {
      kind: "needle",
      file: "harnesses/claude/nested.ts",
      find: "if (file.read && readsAgents",
      replace: "if (readsAgents",
    },
    mustFail: [
      {
        file: "tests/e2e/nested-memory.test.ts",
        title: "CC-4: with no CLAUDE.md in the working directory or above",
      },
    ],
  },
  {
    name: "unsupported-gate-open",
    claims: ["X-20@claude", "X-20@codex", "GK-36"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "return { failure: handler.unsupported, context: [], messages: [] };",
      replace: "return { context: [], messages: [] };",
    },
    mustFail: [
      { file: "tests/e2e/unsupported-gates.test.ts", title: "X-20@claude:" },
      { file: "tests/e2e/unsupported-gates.test.ts", title: "X-20@codex X-24@codex:" },
      { file: "tests/e2e/unsupported-gates.test.ts", title: "GK-36:" },
    ],
  },
  {
    name: "trust-pi-only",
    claims: ["X-11@pi"],
    change: {
      kind: "needle",
      file: "trust.ts",
      find: 'return { state: "undecided", source: undefined, key, problem };',
      replace: 'return { state: "trusted", source: "pi", key, problem };',
    },
    mustFail: [{ file: "tests/e2e/trust.test.ts", title: "X-11@pi PI-32:" }],
  },
  {
    name: "pi-path-strips-at",
    claims: ["PI-22"],
    change: {
      kind: "needle",
      file: "pi.ts",
      find: "let path = raw;",
      replace: 'let path = raw.replace(/^@/, "");',
    },
    mustFail: [{ file: "tests/e2e/pi-tool-paths.test.ts", title: "PI-22 CC-22 CC-30:" }],
  },
  {
    name: "model-window-dropped",
    claims: ["CC-28"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "contextWindow: ctx.model?.contextWindow,",
      replace: "contextWindow: undefined,",
    },
    mustFail: [{ file: "tests/e2e/claude-model-input.test.ts", title: "CC-28:" }],
  },
  {
    name: "agy-skip-any-trigger",
    claims: ["AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/rules.ts",
      find: 'if (source?.trigger.kind !== "always") continue;',
      replace: "if (!source) continue;",
    },
    mustFail: [{ file: "tests/unit/rules.test.ts", title: "AG-54: a global file stays" }],
  },
  {
    name: "agy-skip-ignores-nested-workspace",
    claims: ["AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/rules.ts",
      find: "if (inHome(real) && !inNested) continue;",
      replace: "if (inHome(real)) continue;",
    },
    mustFail: [
      {
        file: "tests/unit/rules.test.ts",
        title: "AG-54: a global file that resolves to an always-on rule of a working directory",
      },
    ],
  },
  {
    name: "agy-skip-confined-to-working-directory",
    claims: ["AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/rules.ts",
      find: "if (!isWithin(root, real)) continue;",
      replace: "if (!isWithin(workspace, real)) continue;",
    },
    mustFail: [
      {
        file: "tests/unit/rules.test.ts",
        title: "AG-54: a global file that resolves to a subfolder AGENTS.md",
      },
    ],
  },
  {
    name: "agy-nested-ignores-repo-root",
    claims: ["AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/rules.ts",
      find: "const nested = [ctx.cwd, workspace, root].filter(inHome);",
      replace: "const nested = [ctx.cwd, workspace].filter(inHome);",
    },
    mustFail: [
      {
        file: "tests/unit/rules.test.ts",
        title:
          "AG-54: a global file that resolves to an always-on rule at the root of a repository",
      },
    ],
  },
  {
    name: "agy-nested-excludes-global-folder-itself",
    claims: ["AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/rules.ts",
      find: "const nested = [ctx.cwd, workspace, root].filter(inHome);",
      replace:
        "const nested = [ctx.cwd, workspace, root].filter((dir) => inHome(dir) && !homeRoots.includes(dir));",
    },
    mustFail: [
      {
        file: "tests/unit/rules.test.ts",
        title: "AG-54: with the working directory equal to ~/.gemini",
      },
    ],
  },
  {
    name: "claude-sed-edit-is-view",
    claims: ["CC-6"],
    change: {
      kind: "needle",
      file: "harnesses/claude/nested.ts",
      find: "if (!quiet || script === undefined || !views.sedScript.test(script)) return undefined;",
      replace: "if (script === undefined) return undefined;",
    },
    mustFail: [
      {
        file: "tests/e2e/rules.test.ts",
        title: "CC-6: a rule with paths does not load when a shell command changes",
      },
    ],
  },
  {
    name: "codex-exit2-empty-blocks",
    claims: ["CX-33"],
    change: { kind: "wrap", harnesses: ["codex"] },
    mustFail: [
      { file: "tests/e2e/exit-codes.test.ts", title: "CX-33 CX-19:" },
      { file: "tests/oracle/codex-output.test.ts", title: "CX-33 CX-19:" },
    ],
  },
  {
    name: "grok-parallel",
    claims: ["X-18@grok"],
    change: { kind: "wrap", harnesses: ["grok"] },
    mustFail: [{ file: "tests/e2e/hook-combination.test.ts", title: "X-18@grok:" }],
  },
  {
    name: "codex-rewrite-in-order",
    claims: ["X-19@codex"],
    change: { kind: "wrap", harnesses: ["codex"] },
    mustFail: [{ file: "tests/e2e/codex-rewrite-order.test.ts", title: "X-19@codex:" }],
  },
  {
    name: "skip-rewrite-validation",
    claims: ["PI-13"],
    change: {
      kind: "needle",
      file: "hooks/apply.ts",
      find: "if (Value.Check(schema as TSchema, input)) return undefined;",
      replace: "return undefined;",
    },
    mustFail: [{ file: "tests/e2e/rewrite-validation.test.ts", title: "PI-13 X-32@pi:" }],
  },
  {
    name: "env-leak",
    claims: ["CX-21"],
    change: { kind: "wrap", harnesses: "all" },
    mustFail: [{ file: "tests/e2e/hook-env.test.ts", title: "CX-21:" }],
  },
  {
    name: "ignore-enable-state",
    claims: ["CX-26"],
    change: { kind: "wrap", harnesses: ["codex"] },
    mustFail: [{ file: "tests/e2e/disable-switches.test.ts", title: "CX-26 X-11@codex:" }],
  },
  {
    name: "stop-cap-no-reset",
    claims: ["CC-40"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: 'resetStops("tool-call");',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/stop-continuation.test.ts",
        title: "CC-40 X-29@claude: the consecutive-continuation count resets",
      },
    ],
  },
];

function withoutEnableState(parse: Parsers): Parsers {
  return {
    ...parse,
    toml(text) {
      const parsed = parse.toml(text);
      if (!parsed.ok) return parsed;
      const hooks = parsed.value.hooks as { state?: Record<string, Record<string, unknown>> };
      for (const entry of Object.values(hooks?.state ?? {})) delete entry.enabled;
      return parsed;
    },
  };
}

type Wrapper = (harness: Harness) => Harness;

const hooks = (harness: Harness, patch: Partial<Harness["hooks"]>): Harness => ({
  ...harness,
  hooks: { ...harness.hooks, ...patch },
});

const WRAPPERS: Record<string, Wrapper> = {
  "codex-exit2-empty-blocks": (h) =>
    hooks(h, {
      parse(handler, binding, data, view, result) {
        const outcome = h.hooks.parse(handler, binding, data, view, result);
        if (result.exitCode !== 2 || result.stderr.trim() !== "") return outcome;
        const { failure: _, ...rest } = outcome;
        return { ...rest, block: "blocked by exit code 2" };
      },
    }),
  "grok-parallel": (h) =>
    hooks(h, {
      policy: (binding, context) => ({
        ...h.hooks.policy(binding, context),
        execution: "parallel",
        stopOn: [],
      }),
    }),
  "codex-rewrite-in-order": (h) =>
    hooks(h, {
      policy: (binding, context) => ({
        ...h.hooks.policy(binding, context),
        rewrite: "last-in-order",
      }),
    }),
  "env-leak": (h) =>
    hooks(h, {
      env(handler, data) {
        const plan = h.hooks.env(handler, data);
        return {
          set: { ...plan.set, CLAUDE_PROJECT_DIR: data.session.launchCwd },
          unset: plan.unset.filter((name) => name !== "CLAUDE_PROJECT_DIR"),
        };
      },
    }),
  "ignore-enable-state": (h) =>
    hooks(h, {
      discover: (ctx: HookDiscoveryContext) =>
        h.hooks.discover({ ...ctx, parse: withoutEnableState(ctx.parse) }),
    }),
};

export function findMutant(name: string): Mutant | undefined {
  return mutants.find((m) => m.name === name);
}

export function wrappedHarnesses(mutant: Mutant): readonly HarnessId[] {
  if (mutant.change.kind !== "wrap") return [];
  return mutant.change.harnesses === "all" ? ALL_HARNESSES : mutant.change.harnesses;
}

export function wrapHarness(name: string, harness: Harness): Harness {
  const wrapper = WRAPPERS[name];
  if (!wrapper) throw new Error(`no wrapper for mutant ${name}`);
  return wrapper(harness);
}
