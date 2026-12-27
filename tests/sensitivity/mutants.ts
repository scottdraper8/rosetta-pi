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
      find: "const nested = [ctx.cwd, start, workspace, root].filter(inHome);\n  if (lexicalRoot !== root && inHome(lexicalRoot)) nested.push(lexicalRoot);",
      replace: "const nested = [ctx.cwd, start, workspace].filter(inHome);",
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
      find: "const nested = [ctx.cwd, start, workspace, root].filter(inHome);",
      replace:
        "const nested = [ctx.cwd, start, workspace, root].filter((dir) => inHome(dir) && !homeRoots.includes(dir));",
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
  {
    name: "grok-list-alias",
    claims: ["GK-11"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: 'list_dir: ["Glob", "LS"],',
      replace: 'list_dir: ["Glob", "LS", "List"],',
    },
    mustFail: [
      { file: "tests/unit/grok-tool-aliases.test.ts", title: "GK-11: a Grok matcher LS selects" },
    ],
  },
  {
    name: "grok-mcp-output-on-builtin-failure",
    claims: ["GK-32"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "if (key === REPLY.mcpOutputKey && !call.mcp) continue;",
      replace: "if (canBlock && key === REPLY.mcpOutputKey && !call.mcp) continue;",
    },
    mustFail: [
      {
        file: "tests/unit/grok-output-replacement.test.ts",
        title: "GK-32: updatedMCPToolOutput is ignored on a built-in tool",
      },
    ],
  },
  {
    name: "grok-failure-replacement-as-json",
    claims: ["GK-32"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "const text = replacementText(call, replacement);",
      replace:
        'const text = canBlock ? replacementText(call, replacement) : typeof replacement === "string" ? replacement : JSON.stringify(replacement);',
    },
    mustFail: [
      {
        file: "tests/unit/grok-output-replacement.test.ts",
        title: "GK-32: on PostToolUseFailure a built-in tool's updatedToolOutput",
      },
    ],
  },
  {
    name: "agy-root-real-path",
    claims: ["X-1@antigravity", "AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/paths.ts",
      find: 'import { dirname, isAbsolute, join, resolve } from "node:path";',
      replace:
        'import { dirname, isAbsolute, join } from "node:path";\nimport { realOrResolved as resolve } from "../../shared.js";',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: the walk follows the working directory's lexical path",
      },
    ],
  },
  {
    name: "agy-root-ignores-pwd",
    claims: ["X-1@antigravity"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/paths.ts",
      find: "return a.dev === b.dev && a.ino === b.ino ? pwd : ctx.cwd;",
      replace: "return ctx.cwd;",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: when Pi reports the resolved working directory",
      },
    ],
  },
  {
    name: "agy-root-git-without-head",
    claims: ["X-1@antigravity", "AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: '{ name: ".git", dirMustContain: "HEAD" }',
      replace: '{ name: ".git", dirMustContain: undefined }',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: a .git folder without HEAD",
      },
    ],
  },
  {
    name: "agy-root-no-hg",
    claims: ["X-1@antigravity", "AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: '    { name: ".hg", dirMustContain: undefined },\n',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: a Mercurial .hg",
      },
    ],
  },
  {
    name: "agy-root-no-repo-tool",
    claims: ["X-1@antigravity", "AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: '    { name: ".repo", dirMustContain: undefined },\n',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: a Mercurial .hg",
      },
    ],
  },
  {
    name: "agy-root-unbounded",
    claims: ["X-1@antigravity", "AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: "maxLevelsUp: 20,",
      replace: "maxLevelsUp: 1000,",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: the walk stops after at most 20 parents",
      },
    ],
  },
  {
    name: "agy-root-too-shallow",
    claims: ["X-1@antigravity", "AG-54"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: "maxLevelsUp: 20,",
      replace: "maxLevelsUp: 18,",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-repo-root.test.ts",
        title: "X-1@antigravity AG-54: the walk stops after at most 20 parents",
      },
    ],
  },
  {
    name: "codex-workspace-roots-dropped",
    claims: ["X-13@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "return roots ? { ...fields, workspace_roots: [data.session.cwd] } : fields;",
      replace: "return fields;",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-workspace-roots.test.ts",
        title: "X-13@codex: a handler with includeWorkspaceRoots gets workspace_roots",
      },
    ],
  },
  {
    name: "codex-workspace-roots-every-event",
    claims: ["X-13@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "(PAYLOAD.workspaceRootsEvents as readonly string[]).includes(handler.nativeEvent)",
      replace: "true",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-workspace-roots.test.ts",
        title: "X-13@codex: a handler with includeWorkspaceRoots gets workspace_roots",
      },
    ],
  },
  {
    name: "codex-workspace-roots-without-opt-in",
    claims: ["X-13@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "handlerData.get(handler)?.includeWorkspaceRoots &&",
      replace: "true &&",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-workspace-roots.test.ts",
        title: "X-13@codex: a handler with includeWorkspaceRoots gets workspace_roots",
      },
    ],
  },
  {
    name: "codex-hooks-both-warns-on-state",
    claims: ["CX-7"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "if (fromJson && fromToml && hasEvents(fromJson) && hasEvents(fromToml))",
      replace: "if (fromJson && fromToml)",
    },
    mustFail: [
      {
        file: "tests/unit/codex-config.test.ts",
        title: "CX-7: a layer with hooks in both hooks.json and config.toml [hooks]",
      },
    ],
  },
  {
    name: "codex-hooks-both-no-warning",
    claims: ["CX-7"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "if (fromJson && fromToml && hasEvents(fromJson) && hasEvents(fromToml))",
      replace: "if (false)",
    },
    mustFail: [
      {
        file: "tests/unit/codex-config.test.ts",
        title: "CX-7: a layer with hooks in both hooks.json and config.toml [hooks]",
      },
    ],
  },
  {
    name: "codex-model-usage-without-cache",
    claims: ["CX-32", "CX-17"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "input_tokens: usage.input + usage.cacheRead + usage.cacheWrite,",
      replace: "input_tokens: usage.input,",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-model-request.test.ts",
        title: "CX-32 CX-17: a completed PostModelRequest carries the response id",
      },
    ],
  },
  {
    name: "codex-model-error-dropped",
    claims: ["CX-32"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "error: status === PAYLOAD.modelStatus.error ? (end?.errorMessage ?? null) : null,",
      replace: "error: null,",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-model-request.test.ts",
        title: "CX-32: a failed PostModelRequest carries the error text",
      },
    ],
  },
  {
    name: "codex-project-sqlite-home-ignored",
    claims: ["CX-22", "CX-31"],
    change: {
      kind: "needle",
      file: "harnesses/codex/goals.ts",
      find: "  const configured = enabledLayers(stack)\n",
      replace:
        '  const configured = enabledLayers(stack)\n    .filter((layer) => layer.kind !== "project")\n',
    },
    mustFail: [
      {
        file: "tests/oracle/codex-goals.test.ts",
        title: "CX-22 CX-31: a trusted project layer's sqlite_home",
      },
    ],
  },
  {
    name: "codex-sqlite-home-no-tilde",
    claims: ["CX-22"],
    change: {
      kind: "needle",
      file: "harnesses/codex/goals.ts",
      find: '  if (raw === "~") return home;\n',
      replace: "  return resolve(base, raw);\n",
    },
    mustFail: [
      {
        file: "tests/oracle/codex-goals.test.ts",
        title: "CX-22: a sqlite_home that starts with ~/ is under the home folder",
      },
    ],
  },
  {
    name: "codex-post-compact-halt-ignored",
    claims: ["CX-30"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: 'if (result.binding.role !== "compact-gate" || !result.halt) continue;',
      replace: "continue;",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-post-compact-stop.test.ts",
        title: "CX-30: a PostCompact hook that returns continue:false aborts the turn",
      },
    ],
  },
  {
    name: "codex-spill-never",
    claims: ["X-15@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/output.ts",
      find: 'if (limit === 0 || approxTokens(Buffer.byteLength(text, "utf8")) <= limit) return text;',
      replace: "return text;",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-hook-spill.test.ts",
        title: "X-15@codex: SessionStart context over 2,500 approximate tokens",
      },
    ],
  },
  {
    name: "codex-spill-ignores-zero-limit",
    claims: ["X-15@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/output.ts",
      find: "if (limit === 0 || approxTokens(",
      replace: "if (approxTokens(",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-hook-spill.test.ts",
        title: "X-15@codex: SessionStart context over 2,500 approximate tokens",
      },
    ],
  },
  {
    name: "codex-system-skills-skipped",
    claims: ["CX-4"],
    change: {
      kind: "needle",
      file: "harnesses/codex/resources.ts",
      find: 'if (layer.kind !== "user" || !bundled) return roots;',
      replace: "return roots;",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-system-skills.test.ts",
        title: "CX-4 X-8@codex: bundled skills Codex extracted",
      },
    ],
  },
  {
    name: "codex-system-skills-follow-symlinks",
    claims: ["X-8@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/resources.ts",
      find: "  skipNames: [],\n  followSymlinks: false,",
      replace: "  skipNames: [],\n  followSymlinks: true,",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-system-skills.test.ts",
        title: "CX-4 X-8@codex: bundled skills Codex extracted",
      },
    ],
  },
  {
    name: "codex-skill-depth-five",
    claims: ["X-8@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/profile.ts",
      find: "  maxDepth: 6,",
      replace: "  maxDepth: 5,",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-system-skills.test.ts",
        title: "X-8@codex: a skill folder six levels below",
      },
    ],
  },
  {
    name: "claude-async-system-message-to-user",
    claims: ["X-21@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "return { context: texts, messages: [] };",
      replace: "return { context, messages };",
    },
    mustFail: [{ file: "tests/e2e/claude-async-hooks.test.ts", title: "X-21@claude:" }],
  },
  {
    name: "claude-settings-edit-not-reloaded",
    claims: ["X-23@claude"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "if (edited.length) load(ctx, (harness) => edited.includes(harness));",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-settings-reload.test.ts",
        title: "X-23@claude: a Claude PreToolUse hook added to settings",
      },
    ],
  },
  {
    name: "claude-run-failure-fires-stop-failure",
    claims: ["X-25@claude"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: 'source: last && last.thinkingLevel === undefined ? "agent" : "request",',
      replace: 'source: "request" as const,',
    },
    mustFail: [
      {
        file: "tests/e2e/claude-stop-run-failure.test.ts",
        title: "X-25@claude: a turn that a Pi virtual model's routing failure ends",
      },
    ],
  },
  {
    name: "claude-switch-abort-interrupts",
    claims: ["X-25@claude"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "leaving || shuttingDown ?",
      replace: "shuttingDown ?",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-interrupt-switch.test.ts",
        title: "X-25@claude: an abort that Pi's session switch makes",
      },
    ],
  },
  {
    name: "claude-effort-ignores-response-level",
    claims: ["CC-27"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "if (reported !== undefined && levels.includes(reported)) return reported;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-effort.test.ts",
        title: "CC-27: effort.level is the response's own level",
      },
    ],
  },
  {
    name: "claude-cancel-fires-post-tool-failure",
    claims: ["CC-31"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: 'data.tool?.result?.isError === true && data.tool.result.abortedBy !== "user",',
      replace: "data.tool?.result?.isError === true,",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-tool-cancel.test.ts",
        title: "CC-31: cancelling a running tool fires no Claude PostToolUseFailure",
      },
    ],
  },
  {
    name: "claude-output-limit-is-stop",
    claims: ["X-30@claude", "CC-54"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "if (cutOff(data)) return STOP_FAILURE.outputLimit;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-stop-failure-types.test.ts",
        title: "X-30@claude CC-54: Claude StopFailure gets the error type",
      },
    ],
  },
  {
    name: "claude-529-not-server-error",
    claims: ["CC-54"],
    change: { kind: "needle", file: "harnesses/claude/profile.ts", find: "529", replace: "599" },
    mustFail: [
      {
        file: "tests/unit/claude-stop-failure.test.ts",
        title: "X-30@claude CC-54: each provider error type",
      },
    ],
  },
  {
    name: "claude-config-dir-ignores-managed-env",
    claims: ["CC-1"],
    change: {
      kind: "needle",
      file: "harnesses/claude/settings.ts",
      find: "const value = managedEnv(ctx, HOME.variable) ?? ctx.env[HOME.variable];",
      replace: "const value = ctx.env[HOME.variable];",
    },
    mustFail: [
      {
        file: "tests/unit/claude-config-dir.test.ts",
        title: "CC-1: CLAUDE_CONFIG_DIR from a managed settings env block",
      },
    ],
  },
  {
    name: "nested-skills-skip-trust",
    claims: ["X-8@claude"],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: 'if (skill.scope === "project" && !isTrusted) continue;',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-nested-skills.test.ts",
        title: "X-8@claude: a subdirectory's skills stay unloaded while the project is not trusted",
      },
    ],
  },
  {
    name: "nested-skills-unqualified",
    claims: ["X-8@claude"],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "const name = clash ? skill.qualifiedName : skill.name;",
      replace: "const name = skill.name;",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-nested-skills.test.ts",
        title: "X-8@claude: a subdirectory's .claude/skills loads the first time",
      },
    ],
  },
  {
    name: "ag-re2-space-includes-vt",
    claims: ["AG-55"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: "[0x0c, 0x0d],",
      replace: "[0x0b, 0x0d],",
    },
    mustFail: [{ file: "tests/unit/matchers.test.ts", title: "AG-16 AG-55: RE2 semantics" }],
  },
  {
    name: "ag-re2-inline-flags-ignored",
    claims: ["AG-16", "AG-55"],
    change: {
      kind: "needle",
      file: "harnesses/common/re2.ts",
      find: "flags = next;",
      replace: "",
    },
    mustFail: [{ file: "tests/unit/matchers.test.ts", title: "AG-16 AG-55: RE2 semantics" }],
  },
  {
    name: "ag-re2-no-case-folding",
    claims: ["AG-55"],
    change: {
      kind: "needle",
      file: "harnesses/common/re2.ts",
      find: 'const extras = flags.fold ? foldExtras(hex(code)) : "";',
      replace: 'const extras = "";',
    },
    mustFail: [{ file: "tests/unit/matchers.test.ts", title: "AG-16 AG-55: RE2 semantics" }],
  },
  {
    name: "ag-re2-js-dot",
    claims: ["AG-55"],
    change: {
      kind: "needle",
      file: "harnesses/common/re2.ts",
      find: ': "[^\\\\n]");',
      replace: ': ".");',
    },
    mustFail: [{ file: "tests/unit/matchers.test.ts", title: "AG-16 AG-55: RE2 semantics" }],
  },
  {
    name: "ag-re2-nested-repeat-unbounded",
    claims: ["AG-16", "AG-55"],
    change: {
      kind: "needle",
      file: "harnesses/common/re2.ts",
      find: "if ((min >= 2 || max >= 2) && need > g.maxRepeat)",
      replace: "if (false)",
    },
    mustFail: [{ file: "tests/unit/matchers.test.ts", title: "AG-16: a matcher RE2 rejects" }],
  },
  {
    name: "ag-overwrite-notice-appended",
    claims: ["AG-30"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "content[0] = { ...first, text: head + first.text };",
      replace: "content[0] = { ...first, text: first.text + head };",
    },
    mustFail: [{ file: "tests/e2e/antigravity-overwrite.test.ts", title: "AG-30:" }],
  },
  {
    name: "ag-overwrite-keys-reversed",
    claims: ["AG-30"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/hooks.ts",
      find: "Buffer.compare(Buffer.from(a), Buffer.from(b)));",
      replace: "Buffer.compare(Buffer.from(b), Buffer.from(a)));",
    },
    mustFail: [{ file: "tests/e2e/antigravity-overwrite.test.ts", title: "AG-30:" }],
  },
  {
    name: "ag-personal-replace-all",
    claims: ["AG-53"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/paths.ts",
      find: "template.replace(PERSONAL.placeholder, () => user)",
      replace: "template.replaceAll(PERSONAL.placeholder, () => user)",
    },
    mustFail: [{ file: "tests/unit/antigravity-personal.test.ts", title: "AG-53 AG-9:" }],
  },
  {
    name: "ag-inject-unknown-step-ignored",
    claims: ["AG-33"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/hooks.ts",
      find: "if (!known.some(",
      replace: "if (false && !known.some(",
    },
    mustFail: [{ file: "tests/oracle/antigravity-decisions.test.ts", title: "AG-33:" }],
  },
  {
    name: "ccfix-size-limit-ignores-model",
    claims: ["CC-4"],
    change: {
      kind: "needle",
      file: "harnesses/claude/nested.ts",
      find: "return access.model !== undefined && limit.earlierModels.test(access.model)",
      replace: "return access.model !== undefined && false",
    },
    mustFail: [
      {
        file: "tests/unit/claude-nested-limit.test.ts",
        title: "CC-4: an on-demand file is cut at 40,000 characters",
      },
    ],
  },
  {
    name: "ccfix-paths-rule-unclipped",
    claims: ["CC-4"],
    change: {
      kind: "needle",
      file: "harnesses/claude/nested.ts",
      find: 'if (rule.trigger.kind === "glob" && rule.trigger.matches(file.path)) items.push(rule);',
      replace: "if (false) items.push(rule);",
    },
    mustFail: [
      {
        file: "tests/unit/claude-nested-limit.test.ts",
        title: "CC-4: a paths rule attached when a matching file is read",
      },
    ],
  },
  {
    name: "ccfix-bash-view-any-output",
    claims: ["CC-4"],
    change: {
      kind: "needle",
      file: "harnesses/claude/nested.ts",
      find: "return printedFileText(access.output, path) ? [{ path, read: false }] : [];",
      replace: "return [{ path, read: false }];",
    },
    mustFail: [
      {
        file: "tests/unit/claude-nested-limit.test.ts",
        title: "CC-4: a single-file Bash view counts only when",
      },
    ],
  },
  {
    name: "ccfix-external-imports-no-dialog",
    claims: ["CC-8"],
    change: {
      kind: "needle",
      file: "harnesses/claude/memory.ts",
      find: "if (!prompt.hasUI || answers.has(realCwd)",
      replace: "if (true || answers.has(realCwd)",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-external-imports.test.ts",
        title: "CC-8: with a UI and no recorded decision",
      },
    ],
  },
  {
    name: "ccfix-external-imports-ignore-config",
    claims: ["CC-8"],
    change: {
      kind: "needle",
      file: "harnesses/claude/memory.ts",
      find: "externalAllowed: recordedDecision(ctx, realCwd) === true ||",
      replace: "externalAllowed:",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-external-imports.test.ts",
        title: "CC-8: a recorded approval in ~/.claude.json",
      },
    ],
  },
  {
    name: "ccfix-status-message-hidden",
    claims: ["CC-15"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "    working(status);\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-tool-patch.test.ts",
        title: "CC-15: a synchronous hook's statusMessage",
      },
    ],
  },
  {
    name: "ccfix-negated-path-selects",
    claims: ["CC-20"],
    change: {
      kind: "needle",
      file: "harnesses/claude/condition.ts",
      find: "if (raw.startsWith(CONDITION.negation)) return false;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-if.test.ts",
        title: "CC-20: a path pattern starting with ! is a gitignore negation",
      },
    ],
  },
  {
    name: "ccfix-tool-glob-anywhere",
    claims: ["CC-20"],
    change: {
      kind: "needle",
      file: "harnesses/claude/condition.ts",
      find: 'if (prefix === undefined || prefix.includes("*")) return false;',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-if.test.ts",
        title: "CC-20: a tool-name glob counts only after",
      },
    ],
  },
  {
    name: "ccfix-windows-path-not-posix",
    claims: ["CC-20"],
    change: {
      kind: "needle",
      file: "harnesses/claude/condition.ts",
      find: 'if (platform !== "win32") return path;',
      replace: "return path;",
    },
    mustFail: [
      {
        file: "tests/unit/claude-if.test.ts",
        title: "CC-20: on Windows a drive path is normalized",
      },
    ],
  },
  {
    name: "ccfix-edit-patch-empty",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: 'structuredPatch: hunks(str(asRecord(result.details)?.patch) ?? ""),',
      replace: "structuredPatch: [],",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-tool-patch.test.ts",
        title: "CC-30: Edit and Write tool_response carry originalFile",
      },
    ],
  },
  {
    name: "ccfix-injection-deny-ignored",
    claims: ["X-10@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/resources.ts",
      find: "const refused = [...rules(INJECTION.denyKey), ...rules(INJECTION.askKey)];",
      replace: "const refused: string[] = [];",
    },
    mustFail: [
      {
        file: "tests/unit/command-render.test.ts",
        title: "X-10@claude: a settings deny rule aborts an injected command",
      },
    ],
  },
  {
    name: "ccfix-injection-unallowed-runs",
    claims: ["X-10@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/resources.ts",
      find: 'return parts.every((part) => anyMatches(allow, part)) ? "allow" : "unknown";',
      replace: 'return "allow";',
    },
    mustFail: [
      {
        file: "tests/unit/command-render.test.ts",
        title: "X-10@claude: a !`command` that nothing allows aborts the invocation before it runs",
      },
    ],
  },
  {
    name: "ccfix-hook-output-not-saved",
    claims: ["X-15@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "const dir = privateSessionDir(OUTPUT.savedDir, sessionId);",
      replace: "const dir = undefined;",
    },
    mustFail: [
      {
        file: "tests/unit/claude-hook-output.test.ts",
        title: "X-15@claude: plain SessionStart stdout over 10,000 characters",
      },
    ],
  },
  {
    name: "ccfix-no-git-bash-fails-open",
    claims: ["X-20@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "failClosed: failClosed || withoutGitBash,",
      replace: "failClosed,",
    },
    mustFail: [
      {
        file: "tests/unit/claude-hook-output.test.ts",
        title: "X-20@claude: on Windows without Git Bash",
      },
    ],
  },
  {
    name: "ccfix-async-start-repeats",
    claims: ["X-21@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: 'if (event === "SessionStart" && repeatsLastStart(handler, binding, data, texts)) return empty;',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-hook-output.test.ts",
        title: "X-21@claude: an async SessionStart hook whose text matches",
      },
    ],
  },
  {
    name: "ccfix-managed-claude-md-skipped",
    claims: ["CC-2"],
    change: {
      kind: "needle",
      file: "harnesses/claude/memory.ts",
      find: 'const items = contextSources(memory, join(managedDir(memory.ctx), MEMORY.managedFile), "managed");',
      replace: "const items: RuleSource[] = [];",
    },
    mustFail: [
      {
        file: "tests/unit/claude-managed.test.ts",
        title: "CC-2: the managed CLAUDE.md and managed claudeMd load",
      },
    ],
  },
  {
    name: "ccfix-managed-skills-skipped",
    claims: ["CC-9"],
    change: {
      kind: "needle",
      file: "harnesses/claude/resources.ts",
      find: '{ scope: "managed", paths: [join(managedDir(ctx), SKILLS.projectDir)] },',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-managed.test.ts",
        title: "CC-9: skills in .claude/skills of the managed settings directory",
      },
    ],
  },
  {
    name: "ccfix-skill-prefix-unknown",
    claims: ["X-8@claude"],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "const lazy = name.startsWith(SKILL_COMMAND)",
      replace: "const lazy = false",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-nested-skills.test.ts",
        title: "X-8@claude: a skill loaded from a subdirectory also runs as /skill:<name>",
      },
    ],
  },
  {
    name: "grok-cut-off-reply-runs-stop",
    claims: ["GK-19"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: "data.settle.stopReason === SESSION.outputLimitStop",
      replace: 'data.settle.stopReason === "never"',
    },
    mustFail: [
      { file: "tests/e2e/grok-stop-failure-output-limit.test.ts", title: "GK-19 X-30@grok:" },
    ],
  },
  {
    name: "grok-input-never-cut",
    claims: ["GK-18"],
    change: {
      kind: "needle",
      file: "harnesses/grok/views.ts",
      find: "if (call.mcp || size(input) <= PAYLOAD.toolInputCapBytes) return whole;",
      replace: "return whole;",
    },
    mustFail: [
      {
        file: "tests/unit/grok-input-limits.test.ts",
        title: "GK-18: a Grok tool input whose JSON passes 128 KiB",
      },
      { file: "tests/e2e/grok-reply-limits.test.ts", title: "GK-18 X-32@grok:" },
    ],
  },
  {
    name: "grok-cut-mark-rewrite-runs",
    claims: ["X-32@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/views.ts",
      find: "return updated.includes(PAYLOAD.truncatedMark) ? { ok: false } : { ok: true, value: updated };",
      replace: "return { ok: true, value: updated };",
    },
    mustFail: [{ file: "tests/unit/grok-input-limits.test.ts", title: "X-32@grok GK-18:" }],
  },
  {
    name: "grok-non-object-rewrite-blocks",
    claims: ["X-32@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "if (!record) return outcome({ ...base, failure: `",
      replace: "if (!record) return outcome({ ...base, block: `",
    },
    mustFail: [{ file: "tests/unit/grok-input-limits.test.ts", title: "X-32@grok X-20@grok:" }],
  },
  {
    name: "grok-blank-overflow-past-limit",
    claims: ["X-15@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "if (!result.stdoutTruncated || result.stdoutOverflowBlank) return false;",
      replace: "if (!result.stdoutTruncated) return false;",
    },
    mustFail: [
      {
        file: "tests/unit/grok-input-limits.test.ts",
        title: "X-15@grok: a Grok reply cut at 8 MiB",
      },
      {
        file: "tests/e2e/grok-reply-limits.test.ts",
        title: "X-15@grok: a Grok PreToolUse reply longer than 8 MiB",
      },
    ],
  },
  {
    name: "grok-no-value-limit",
    claims: ["X-15@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "if (count(read.value) > OUTPUT.valueLimit)",
      replace: "if (count(read.value) > Number.POSITIVE_INFINITY)",
    },
    mustFail: [
      {
        file: "tests/unit/grok-input-limits.test.ts",
        title: "X-15@grok: a Grok reply building more than 524,288",
      },
    ],
  },
  {
    name: "grok-no-policy-recheck",
    claims: ["X-19@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: '...(event === "PreToolUse" ? { recheck } : {}),',
      replace: "...{},",
    },
    mustFail: [{ file: "tests/e2e/grok-policy-recheck.test.ts", title: "X-19@grok:" }],
  },
  {
    name: "grok-worktree-ignored",
    claims: ["X-1@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/paths.ts",
      find: "worktreeMoved: opened.moved,",
      replace: "worktreeMoved: false,",
    },
    mustFail: [{ file: "tests/unit/grok-workspace.test.ts", title: "X-1@grok GK-2:" }],
  },
  {
    name: "grok-unopenable-repo-loads",
    claims: ["X-1@grok", "GK-6"],
    change: {
      kind: "needle",
      file: "harnesses/grok/discover.ts",
      find: "if (!ws.noProjectHooks && ws.unopenable === undefined) {",
      replace: "if (!ws.noProjectHooks) {",
    },
    mustFail: [{ file: "tests/unit/grok-workspace.test.ts", title: "X-1@grok GK-6:" }],
  },
  {
    name: "grok-windows-no-pathext",
    claims: ["GK-27"],
    change: {
      kind: "needle",
      file: "harnesses/grok/discover.ts",
      find: 'return ["", ...listed];',
      replace: 'return [""];',
    },
    mustFail: [{ file: "tests/unit/grok-workspace.test.ts", title: "GK-27:" }],
  },
  {
    name: "grok-no-bundled-skills",
    claims: ["GK-3"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: 'items.push(...skillRoots("grok", "user", [join(home, SKILLS.bundledDir)], SCAN, seen));',
      replace: "",
    },
    mustFail: [{ file: "tests/unit/grok-workspace.test.ts", title: "GK-3:" }],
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
