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
    name: "codex-capture-hook-run-id-quote",
    claims: ["X-29@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: '.replaceAll(\'"\', "&quot;")',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 X-29@codex: a Stop block and a Stop exit 2",
      },
    ],
  },
  {
    name: "codex-capture-tool-block-text",
    claims: ["CX-19"],
    change: {
      kind: "needle",
      file: "harnesses/codex/profile.ts",
      find: 'blockedTool: ". Tool: ",',
      replace: 'blockedTool: " Tool: ",',
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19: a PreToolUse deny on an MCP tool",
      },
    ],
  },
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
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 CX-33: a PreToolUse hook that exits 2 with stderr blocks",
      },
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
    name: "grok-no-list-alias",
    claims: ["GK-11"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: 'list_dir: ["Glob", "LS", "List"],',
      replace: 'list_dir: ["Glob", "LS"],',
    },
    mustFail: [
      { file: "tests/unit/grok-tool-aliases.test.ts", title: "GK-11: Grok matchers LS and List" },
    ],
  },
  {
    name: "grok-mcp-output-on-builtin",
    claims: ["GK-32"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "if (key === REPLY.mcpOutputKey && !call.mcp) continue;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/grok-output-replacement.test.ts",
        title: "GK-32: updatedMCPToolOutput replaces an MCP tool's output",
      },
    ],
  },
  {
    name: "grok-failure-replacement-applied",
    claims: ["GK-32"],
    change: {
      kind: "needle",
      file: "harnesses/grok/reply.ts",
      find: "for (const key of canBlock ? REPLY.outputKeys : []) {",
      replace: "for (const key of REPLY.outputKeys) {",
    },
    mustFail: [
      {
        file: "tests/unit/grok-output-replacement.test.ts",
        title: "GK-32: on PostToolUseFailure neither",
      },
    ],
  },
  {
    name: "grok-halted-call-aborted",
    claims: ["GK-33", "GK-46"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: "haltedCallText: OUTPUT.haltedCall,",
      replace: "",
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "GK-33 GK-46 GK-19 X-25@grok:" }],
  },
  {
    name: "grok-stop-consulted-at-cap",
    claims: ["X-29@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: "consultAtCap: false,",
      replace: "consultAtCap: true,",
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "X-29@grok GK-23:" }],
  },
  {
    name: "grok-stop-feedback-default",
    claims: ["X-29@grok", "GK-23"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: "stopFeedback: OUTPUT.stopFeedback,",
      replace: "",
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "X-29@grok GK-23:" }],
  },
  {
    name: "grok-description-optional",
    claims: ["GK-12"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: 'required: { run_terminal_command: ["command", "description"] },',
      replace: 'required: { run_terminal_command: ["command"] },',
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "GK-12 GK-46 X-32@grok:" }],
  },
  {
    name: "grok-start-mode-bypass",
    claims: ["GK-17"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: 'startPermissionMode: "default",',
      replace: 'startPermissionMode: "bypassPermissions",',
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "GK-17 GK-19 X-22@grok:" }],
  },
  {
    name: "grok-read-mark-every-five",
    claims: ["GK-13"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: "readMarkEvery: 10,",
      replace: "readMarkEvery: 5,",
    },
    mustFail: [
      { file: "tests/e2e/grok-captures.test.ts", title: "GK-13 GK-14 GK-15 GK-16 GK-17 GK-21:" },
    ],
  },
  {
    name: "grok-bash-output-plain",
    claims: ["GK-21", "GK-31"],
    change: {
      kind: "needle",
      file: "harnesses/grok/views.ts",
      find: "output_for_prompt: JSON.stringify({ output, exitCode }),",
      replace: "output_for_prompt: output,",
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "GK-21 GK-31:" }],
  },
  {
    name: "grok-no-reason-details",
    claims: ["GK-19"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: "if (by && by.handler.harness === handler.harness)",
      replace: "if (false)",
    },
    mustFail: [
      { file: "tests/e2e/grok-captures.test.ts", title: "GK-33 GK-46 GK-19 X-25@grok:" },
      { file: "tests/e2e/grok-captures.test.ts", title: "GK-19 GK-22 X-25@grok:" },
    ],
  },
  {
    name: "grok-claude-settings-off",
    claims: ["GK-6", "GK-34"],
    change: {
      kind: "needle",
      file: "harnesses/grok/discover.ts",
      find: "const claudeOn = !compatOff(userConfig, claude.vendor);",
      replace: "const claudeOn = false;",
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "GK-6 GK-34 H3:" }],
  },
  {
    name: "grok-session-end-parallel",
    claims: ["X-22@grok", "X-18@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: 'execution: atEnd && event !== "SessionEnd" ? "parallel" : "sequential",',
      replace: 'execution: atEnd ? "parallel" : "sequential",',
    },
    mustFail: [{ file: "tests/e2e/grok-session-end.test.ts", title: "X-22@grok X-18@grok:" }],
  },
  {
    name: "grok-transcript-before-file",
    claims: ["GK-17"],
    change: {
      kind: "needle",
      file: "harnesses/grok/hooks.ts",
      find: "data.session.file && existsSync(data.session.file) ? data.session.file : undefined;",
      replace: "data.session.file ? data.session.file : undefined;",
    },
    mustFail: [{ file: "tests/e2e/grok-captures.test.ts", title: "GK-17 GK-19 X-22@grok:" }],
  },
  {
    name: "grok-no-resolved-path",
    claims: ["GK-13"],
    change: {
      kind: "needle",
      file: "harnesses/grok/views.ts",
      find: "...(file && known.absolutePath !== undefined ? { resolvedPath: known.absolutePath } : {}),",
      replace: "",
    },
    mustFail: [
      { file: "tests/e2e/grok-captures.test.ts", title: "GK-13 GK-14 GK-15 GK-16 GK-17 GK-21:" },
    ],
  },
  {
    name: "grok-hidden-skills-kept",
    claims: ["X-8@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: "skipHidden: true,",
      replace: "skipHidden: false,",
    },
    mustFail: [{ file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-3 X-8@grok:" }],
  },
  {
    name: "grok-gitignore-unread",
    claims: ["GK-72"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: "if (insideRoot !== undefined && ignored(path)) {",
      replace: "if (false) {",
    },
    mustFail: [
      { file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-2 GK-71 GK-72 GK-73:" },
    ],
  },
  {
    name: "grok-rule-frontmatter-kept",
    claims: ["GK-73"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: 'const body = (kind === "rule" ? readFrontmatter(ctx.parse, text).body : text).trim();',
      replace: "const body = text.trim();",
    },
    mustFail: [
      { file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-2 GK-71 GK-72 GK-73:" },
      { file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-73: a .grok/rules file" },
    ],
  },
  {
    name: "grok-command-no-paragraph",
    claims: ["GK-4"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: 'description: description.kind === "ok" ? description.value : firstParagraph(body),',
      replace: 'description: description.kind === "ok" ? description.value : undefined,',
    },
    mustFail: [{ file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-4:" }],
  },
  {
    name: "grok-command-name-unnormalized",
    claims: ["GK-4"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: "const name = normalName(declared.value);",
      replace: 'const name = declared.value.trim().replace(/[\\s_]+/g, "-");',
    },
    mustFail: [{ file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-4:" }],
  },
  {
    name: "grok-worktree-skills-walk",
    claims: ["X-1@grok"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: "const upward = ws.worktreeMoved ? [ws.cwd] : [...ws.rulesDirs].reverse();",
      replace: "const upward = [...ws.rulesDirs].reverse();",
    },
    mustFail: [
      {
        file: "tests/e2e/grok-resource-captures.test.ts",
        title: "X-1@grok GK-3: when core.worktree",
      },
    ],
  },
  {
    name: "grok-skills-disabled-unread",
    claims: ["GK-74"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: "if (!settings.disabled.has(name)) continue;",
      replace: "continue;",
    },
    mustFail: [{ file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-2 GK-74:" }],
  },
  {
    name: "grok-skills-ignore-unread",
    claims: ["GK-74"],
    change: {
      kind: "needle",
      file: "scan.ts",
      find: "if (policy.skipPaths?.some((path) => isWithin(path, dir))) return;",
      replace: "",
    },
    mustFail: [{ file: "tests/e2e/grok-resource-captures.test.ts", title: "GK-2 GK-74:" }],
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
      find: "...(roots ? { workspace_roots: [session.cwd] } : {}),",
      replace: "",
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
      find: "(PAYLOAD.workspaceRootsEvents as readonly string[]).includes(event)",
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
        title: "CX-7: a config.toml whose [hooks] holds only state",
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
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-7 CX-27: hooks.json and config.toml [hooks] in one layer both run",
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
        title:
          "CX-4 X-8@codex: with provider-bundled skills turned on in /rosetta imports, bundled skills Codex extracted",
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
        title:
          "CX-4 X-8@codex: with provider-bundled skills turned on in /rosetta imports, bundled skills Codex extracted",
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
    name: "ag-stop-block-continues",
    claims: ["AG-32"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/hooks.ts",
      find: "if (fields[r.decision] !== r.continue) return empty;",
      replace:
        'if (fields[r.decision] !== r.continue && fields[r.decision] !== "block") return empty;',
    },
    mustFail: [
      {
        file: "tests/e2e/stop-continuation.test.ts",
        title: "AG-32: an Antigravity Stop hook's block decision lets the run end",
      },
    ],
  },
  {
    name: "ag-stop-reason-dropped",
    claims: ["AG-32"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/hooks.ts",
      find: "continueWith: stringField(fields, r.reason) || r.continueReason",
      replace: "continueWith: r.continueReason",
    },
    mustFail: [
      {
        file: "tests/e2e/stop-continuation.test.ts",
        title:
          "AG-32: an Antigravity Stop hook's continue decision continues the run with its reason",
      },
    ],
  },
  {
    name: "ag-force-continue-ignored",
    claims: ["AG-51"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/hooks.ts",
      find: "if (behavior === REPLY.steps.forceContinue)",
      replace: 'if (behavior === "")',
    },
    mustFail: [
      {
        file: "tests/e2e/stop-continuation.test.ts",
        title: "AG-51 X-29@antigravity: an Antigravity PostInvocation hook's force_continue",
      },
    ],
  },
  {
    name: "engine-turn-continue-kept",
    claims: ["AG-51"],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "    lastTurnContinue = results.filter(",
      replace: "    lastTurnContinue = [...lastTurnContinue, ...results].filter(",
    },
    mustFail: [
      {
        file: "tests/e2e/stop-continuation.test.ts",
        title: "AG-51 X-29@antigravity: an Antigravity PostInvocation hook's force_continue",
      },
    ],
  },
  {
    name: "ag-context-malformed-stripped",
    claims: ["AG-2"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/rules.ts",
      find: "const body = (front.error === undefined ? front.body : text).trim();",
      replace: "const body = front.body.trim();",
    },
    mustFail: [
      {
        file: "tests/e2e/rules.test.ts",
        title: "AG-2: a global GEMINI.md whose frontmatter does not parse",
      },
    ],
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
      find: "structuredPatch: editPatch(shown, call, result),",
      replace: "structuredPatch: [],",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-21 CC-22 CC-23 CC-24 CC-25 CC-26 CC-30: Pi's read, write",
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
      find: "paths: [join(home, SKILLS.bundledDir), join(home, SKILLS.managedDir)],",
      replace: "paths: [join(home, SKILLS.managedDir)],",
    },
    mustFail: [{ file: "tests/unit/grok-workspace.test.ts", title: "GK-3:" }],
  },
  {
    name: "grok-agents-numeric-name-typed",
    claims: ["GK-39"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: 'return typeof value === "number" && typeof text[key] === "string" ? text[key] : undefined;',
      replace: 'return typeof value === "number" ? String(value) : undefined;',
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: a project agent wins over a user agent",
      },
    ],
  },
  {
    name: "grok-agents-numeric-name-refused",
    claims: ["GK-39"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "if (textOf(data, text, AGENTS.nameKey) === undefined)",
      replace: 'if (typeof data[AGENTS.nameKey] !== "string")',
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: a project agent wins over a user agent",
      },
    ],
  },
  {
    name: "grok-agents-parent-first",
    claims: ["GK-38"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "return [...project, {",
      replace: "return [...project.reverse(), {",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: launched in pkg or at the repo root",
      },
    ],
  },
  {
    name: "grok-agents-duplicates-kept",
    claims: ["GK-38"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "const winner = seen.get(name);",
      replace: "const winner = undefined;",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: launched in pkg or at the repo root",
      },
    ],
  },
  {
    name: "grok-agents-parent-outside-repo",
    claims: ["GK-38"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "return [...project, {",
      replace:
        'return [...project, { dir: join(ctx.cwd, "..", AGENTS.projectDir), scope: "project" }, {',
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38: outside a repository only the working directory's .grok/agents",
      },
    ],
  },
  {
    name: "grok-agents-bundled-registered",
    claims: ["GK-38", "GK-43"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: 'return [...project, { dir: join(homePath(ctx), AGENTS.userDir), scope: "user" }];',
      replace:
        'return [...project, { dir: join(homePath(ctx), AGENTS.userDir), scope: "user" }, { dir: join(homePath(ctx), AGENTS.bundledDir), scope: "user" }];',
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-79 GK-43: $GROK_HOME/agents files are user agents",
      },
    ],
  },
  {
    name: "grok-agents-user-shadows-builtin",
    claims: ["GK-38", "GK-79"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: 'if (scope !== "project" && (AGENTS.builtinNames',
      replace: "if (false && (AGENTS.builtinNames",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-79 GK-43: $GROK_HOME/agents files are user agents",
      },
    ],
  },
  {
    name: "grok-agents-profile-names-reserved",
    claims: ["GK-79"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: 'builtinNames: ["general-purpose", "explore", "plan"],',
      replace: 'builtinNames: ["general-purpose", "explore", "plan", "cursor"],',
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-79 GK-43: $GROK_HOME/agents files are user agents",
      },
    ],
  },
  {
    name: "grok-agents-claude-folders",
    claims: ["GK-38"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "configRoots(ctx, [AGENTS.projectDir], [])",
      replace: "configRoots(ctx, [AGENTS.projectDir, ...AGENTS.declined], [])",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-38: Grok's Claude Code agent folders" },
    ],
  },
  {
    name: "grok-agents-enums-unchecked",
    claims: ["GK-39"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "for (const [key, allowed] of Object.entries(AGENTS.enums)) {",
      replace: "for (const [key, allowed] of Object.entries({} as Record<string, string[]>)) {",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: launched in pkg or at the repo root",
      },
    ],
  },
  {
    name: "grok-agents-name-from-file",
    claims: ["GK-39"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "const name = textOf(data, scalars, AGENTS.nameKey) as string;",
      replace: "const name = basename(path, AGENTS.extension);",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: launched in pkg or at the repo root",
      },
    ],
  },
  {
    name: "grok-agents-number-description-refused",
    claims: ["GK-39"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "if (textOf(data, text, AGENTS.descriptionKey) === undefined)",
      replace: 'if (typeof data[AGENTS.descriptionKey] !== "string")',
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-38 GK-39 GK-79: launched in pkg or at the repo root",
      },
    ],
  },
  {
    name: "grok-agents-settings-dropped",
    claims: ["GK-39"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "    if (isSet(data[key])) found.push(phrase);\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-39: Grok agent settings a Pi subagent cannot apply",
      },
    ],
  },
  {
    name: "grok-agents-no-claude-tool-names",
    claims: ["GK-40"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "const tools = nativeTools(entry) ?? AGENT_TOOLS.vendor[entry];",
      replace: "const tools = nativeTools(entry);",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-40: a Grok tools allowlist takes Grok tool names",
      },
    ],
  },
  {
    name: "grok-agents-glob-unmapped",
    claims: ["GK-40"],
    change: {
      kind: "needle",
      file: "harnesses/grok/profile.ts",
      find: '    glob: ["find", "ls"],\n',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-40: a Grok tools allowlist takes Grok tool names",
      },
    ],
  },
  {
    name: "grok-agents-unknown-tool-keeps-all",
    claims: ["GK-40"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "    chosen = picked;\n    restricted = true;\n",
      replace:
        "    if (!unknown.length) {\n      chosen = picked;\n      restricted = true;\n    }\n",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-40: a Grok tools allowlist entry that names no tool",
      },
    ],
  },
  {
    name: "grok-agents-deny-applied",
    claims: ["GK-40"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "      if (translated.unknown.length)\n",
      replace:
        "      const denied = (toolList(data[AGENT_TOOLS.deniedKey]) ?? []) as string[];\n      if (denied.length) translated.tools = (translated.tools ?? TOOLS.piBuiltins).filter((tool) => !denied.some((entry) => nativeTools(entry)?.includes(tool)));\n      if (translated.unknown.length)\n",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-40: Grok's daemon route does not apply disallowedTools",
      },
      {
        file: "tests/e2e/grok-agents.test.ts",
        title: "GK-38 GK-40 GK-41: pi-subagentura runs a Grok agent file",
      },
    ],
  },
  {
    name: "grok-agents-deny-unreported",
    claims: ["GK-40"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "if (isSet(data[AGENT_TOOLS.deniedKey]))",
      replace: "if (false)",
    },
    mustFail: [
      {
        file: "tests/unit/grok-agents.test.ts",
        title: "GK-40: Grok's daemon route does not apply disallowedTools",
      },
    ],
  },
  {
    name: "grok-agents-capability-ignored",
    claims: ["GK-40"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "const allowed = mode === undefined ? all :",
      replace: "const allowed = true ? all :",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-40: a Grok capabilityMode limits" },
    ],
  },
  {
    name: "grok-agents-file-model-first",
    claims: ["GK-41"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "modelOf(subagents.models[name]) ?? modelOf(data[AGENT_MODEL.modelKey])",
      replace: "modelOf(data[AGENT_MODEL.modelKey]) ?? modelOf(subagents.models[name])",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-41: a [subagents.models] pin" },
    ],
  },
  {
    name: "grok-agents-pin-falls-to-file",
    claims: ["GK-41"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "ids: [id], written: id }",
      replace:
        "ids: [id, modelOf(data[AGENT_MODEL.modelKey]) ?? id].filter((item, index, all) => all.indexOf(item) === index), written: id }",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-41: a [subagents.models] pin" },
    ],
  },
  {
    name: "grok-agents-effort-dropped",
    claims: ["GK-41"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: 'if (typeof effort === "string") agent.thinkingLevel = effort as AgentThinkingLevel;',
      replace: "",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-41: a [subagents.models] pin" },
    ],
  },
  {
    name: "grok-agents-env-ignored",
    claims: ["GK-42"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "  if (fromEnv !== undefined)\n",
      replace: "  if (fromEnv === false)\n",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-42: GROK_SUBAGENTS overrides" },
    ],
  },
  {
    name: "grok-agents-toggle-ignored",
    claims: ["GK-42"],
    change: {
      kind: "needle",
      file: "harnesses/grok/agents.ts",
      find: "if (subagents.toggle[name] === false) {",
      replace: "if (false) {",
    },
    mustFail: [
      { file: "tests/unit/grok-agents.test.ts", title: "GK-42: GROK_SUBAGENTS overrides" },
    ],
  },
  {
    name: "agent-register-skipped",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "      pi.events.emit(SUBAGENTURA.event, request);\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-43 CC-62 CC-64: at session start a Claude agent file is registered",
      },
    ],
  },
  {
    name: "agent-not-loaded-unreported",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: 'if (status.kind === "not-loaded") next.notLoaded = true;',
      replace: 'if (status.kind === "not-loaded") next.notLoaded = false;',
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-43: without pi-subagentura no agent is registered",
      },
    ],
  },
  {
    name: "agent-trust-ignored",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: 'if (agent.scope === "project" && !trusted) {',
      replace: 'if (agent.scope === "project" && trusted === undefined) {',
    },
    mustFail: [
      {
        file: "tests/e2e/subagents-trust.test.ts",
        title: "PI-43: a project agent waits for Rosetta's trust decision",
      },
    ],
  },
  {
    name: "agent-trust-change-ignored",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "        agents?.refresh(ctx);\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents-trust.test.ts",
        title: "PI-43: a project agent waits for Rosetta's trust decision",
      },
    ],
  },
  {
    name: "agent-user-scope-first",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "{ managed: 0, project: 1, user: 2 }",
      replace: "{ managed: 0, project: 2, user: 1 }",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-43: two harness agents with one name are registered once",
      },
    ],
  },
  {
    name: "agent-dedupe-off",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "      if (winner) {",
      replace: '      if (winner && agent.name === "") {',
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-43: two harness agents with one name are registered once",
      },
    ],
  },
  {
    name: "agent-profile-clash-ignored",
    claims: ["PI-45"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "const clash = profileClash(ctx, agent.name);",
      replace: 'const clash = profileClash(ctx, "") && undefined;',
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-45: an agent named like a pi-subagentura profile file",
      },
    ],
  },
  {
    name: "agent-project-profile-ignored",
    claims: ["PI-45"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "    dirs.unshift(join(ctx.cwd, ...SUBAGENTURA.projectProfileDir));",
      replace: "    dirs.slice(0);",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-45: an agent named like a pi-subagentura profile file",
      },
    ],
  },
  {
    name: "agent-model-ignores-credentials",
    claims: ["PI-48"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: "    pick(all.filter((item) => item.available)) ??\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-48: a harness model resolves on a Pi provider that has credentials",
      },
    ],
  },
  {
    name: "agent-model-own-provider-skipped",
    claims: ["PI-46", "PI-48"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: "    pick(all.filter((item) => model.providers.includes(item.provider)));",
      replace: "    undefined;",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-46 PI-48 CC-63 CX-37 GK-41 AG-60: each harness's model is resolved",
      },
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-48 CC-63 AG-60: every Claude alias and Antigravity tier resolves",
      },
    ],
  },
  {
    name: "agent-model-bare-id",
    claims: ["PI-46"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: "  if (found) return { value: value(found) };",
      replace: "  if (found) return { value: found.id };",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-46 PI-48 CC-63 CX-37 GK-41 AG-60: each harness's model is resolved",
      },
    ],
  },
  {
    name: "agent-model-oldest-version",
    claims: ["PI-48", "CC-63"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: "members.sort((a, b) => compareVersions(b.version, a.version) || byProvider(a.item, b.item));",
      replace:
        "members.sort((a, b) => compareVersions(a.version, b.version) || byProvider(a.item, b.item));",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-46 PI-48 CC-63 CX-37 GK-41 AG-60: each harness's model is resolved",
      },
    ],
  },
  {
    name: "agent-model-dateless-revision",
    claims: ["PI-48"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: "/-v\\d+(?::\\d+)?$/",
      replace: "/-v\\d+:\\d+$/",
    },
    mustFail: [
      {
        file: "tests/unit/model-ids.test.ts",
        title: "PI-48: the ids Pi's own registry gives one Claude model",
      },
      {
        file: "tests/unit/model-ids.test.ts",
        title: "PI-48: every Claude model id Pi lists",
      },
    ],
  },
  {
    name: "agent-model-dotted-version",
    claims: ["PI-48"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: '  return text.replace(MODEL_IDS.versionDot, "$1-");',
      replace: "  return text;",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-48: a harness model resolves on a Pi provider that has credentials",
      },
      {
        file: "tests/unit/model-ids.test.ts",
        title: "PI-48: the ids Pi's own registry gives one Claude model",
      },
    ],
  },
  {
    name: "agent-model-router-prefix",
    claims: ["PI-48"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: '  text = text.slice(text.lastIndexOf("/") + 1).replace(MODEL_IDS.vendorPrefix, "");',
      replace: '  text = text.replace(MODEL_IDS.vendorPrefix, "");',
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-48: a harness model resolves on a Pi provider that has credentials",
      },
      {
        file: "tests/unit/model-ids.test.ts",
        title: "PI-48: the ids Pi's own registry gives one Claude model",
      },
    ],
  },
  {
    name: "agent-model-parent-ignored",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "models.ts",
      find: "    model.followParent &&\n",
      replace: "    false &&\n",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "CC-63 PI-50: a Claude family alias runs on the parent's model",
      },
    ],
  },
  {
    name: "agent-model-switch-ignored",
    claims: ["PI-50", "CC-63"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "      refresh(ctx, { provider: event.model.provider, id: event.model.id });",
      replace: "      void ctx;",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "CC-63 PI-50: a Claude family alias runs on the parent's model",
      },
    ],
  },
  {
    name: "agent-model-drop-unregistered",
    claims: ["PI-46"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: `  return { definition, droppedModel: \`\${agent.model.written} (\${resolved.problem})\`, notes };`,
      replace: "  throw new Error(resolved.problem);",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-46 PI-48 CC-63 CX-37 GK-41 AG-60: each harness's model is resolved",
      },
    ],
  },
  {
    name: "agent-refresh-keeps-registrations",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "    dispose();\n    const parent =",
      replace: "    const parent =",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents-trust.test.ts",
        title: "PI-43: a project agent waits for Rosetta's trust decision",
      },
    ],
  },
  {
    name: "agent-description-raw",
    claims: ["PI-44"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: 'let description = agent.description.replace(/\\s+/g, " ").trim();',
      replace: "let description = agent.description.trim();",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-44: an agent pi-subagentura refuses is reported with its error",
      },
    ],
  },
  {
    name: "agent-description-unshortened",
    claims: ["PI-44"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "if (description.length > SUBAGENTURA.descriptionMax) {",
      replace: "if (description.length > SUBAGENTURA.descriptionMax * 1000) {",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-44: an agent pi-subagentura refuses is reported with its error",
      },
    ],
  },
  {
    name: "agent-list-missing",
    claims: ["PI-49", "CC-67"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "    sections[AGENT_LIST.section] = [",
      replace: "    void [AGENT_LIST.section, ",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-49 CC-67 CX-42 GK-43 AG-61: the model is shown each registered agent",
      },
    ],
  },
  {
    name: "agent-list-unfiltered",
    claims: ["PI-49"],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: '    const listed = (report?.entries ?? []).filter((entry) => entry.status.kind === "registered");',
      replace: "    const listed = report?.entries ?? [];",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-49 CC-67 CX-42 GK-43 AG-61: the model is shown each registered agent",
      },
    ],
  },
  {
    name: "agent-trust-question-silent",
    claims: ["PI-43"],
    change: {
      kind: "needle",
      file: "rosetta.ts",
      find: "      ...(agents?.withheld(ctx) ?? []),\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents-trust.test.ts",
        title: "PI-43: a project agent waits for Rosetta's trust decision",
      },
    ],
  },
  {
    name: "codex-agents-not-recursive",
    claims: ["CX-35"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "if (directory) pending.push(path);",
      replace: "if (directory) void path;",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-35 CX-36: a standalone role file anywhere below CODEX_HOME/agents",
      },
    ],
  },
  {
    name: "codex-agents-untrusted-project",
    claims: ["CX-35"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "loadRoles(ctx, enabledLayers(stack), diagnostics)",
      replace: "loadRoles(ctx, stack.layers, diagnostics)",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-35: a project's .codex/agents loads only when Codex trusts the project",
      },
    ],
  },
  {
    name: "codex-agents-declared-file-twice",
    claims: ["CX-35"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "    if (declaredFiles.has(path)) continue;\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-35 CX-36: an [agents.<name>] table's relative config_file",
      },
    ],
  },
  {
    name: "codex-agents-table-description-wins",
    claims: ["CX-36"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "description: file.description ?? role.description,",
      replace: "description: role.description ?? file.description,",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-35 CX-36: an [agents.<name>] table's relative config_file",
      },
    ],
  },
  {
    name: "codex-agents-instructions-optional",
    claims: ["CX-36"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "if (instructions === undefined && hint === undefined)",
      replace: "if (instructions === undefined && hint === null)",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-36: a standalone file without developer_instructions",
      },
    ],
  },
  {
    name: "codex-agents-last-file-wins",
    claims: ["CX-36"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "if (found.has(file.name)) {",
      replace: "if (found.size < 0) {",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-36: within a layer the first role of a name wins",
      },
    ],
  },
  {
    name: "codex-agents-no-lower-fields",
    claims: ["CX-36"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "description: role.description ?? lower?.description,",
      replace: "description: role.description,",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-36: within a layer the first role of a name wins",
      },
    ],
  },
  {
    name: "codex-agents-effort-verbatim",
    claims: ["CX-41"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "return Object.hasOwn(AGENT_ROLE.efforts, written) ? AGENT_ROLE.efforts[written] : undefined;",
      replace: "return written as AgentThinkingLevel;",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-37 CX-41: model becomes an openai model",
      },
    ],
  },
  {
    name: "codex-agents-shell-tool-ignored",
    claims: ["CX-37"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "...(shellOff ? { tools: AGENT_ROLE.toolsWithoutShell } : {}),",
      replace: "...{},",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-37 CX-41: model becomes an openai model",
      },
    ],
  },
  {
    name: "codex-agents-provider-codex",
    claims: ["CX-37"],
    change: {
      kind: "needle",
      file: "harnesses/codex/profile.ts",
      find: 'providers: ["openai", "openai-codex"],',
      replace: 'providers: ["openai-codex"],',
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-37 CX-41: model becomes an openai model",
      },
    ],
  },
  {
    name: "codex-agents-no-defaults",
    claims: ["CX-37"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "const defaults = asRecord(config[AGENTS.table]) ?? {};",
      replace: "const defaults: Record<string, unknown> = {};",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-37: agents.default_subagent_model",
      },
    ],
  },
  {
    name: "codex-agents-enabled-ignored",
    claims: ["CX-39"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "if (agentsDisabled(config)) {",
      replace: "if (agentsDisabled({})) {",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-39: agents.enabled = false",
      },
    ],
  },
  {
    name: "codex-agents-v2-ignored",
    claims: ["CX-39"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "return !v2Enabled && asRecord",
      replace: "return asRecord",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-39: agents.enabled = false",
      },
    ],
  },
  {
    name: "codex-agents-symlink-followed",
    claims: ["CX-40"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "if (lstatSync(role.configFile, { throwIfNoEntry: false })?.isSymbolicLink()) {",
      replace: "if (lstatSync(role.configFile, { throwIfNoEntry: false })?.isFIFO()) {",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-40: a role whose file is a symlink",
      },
    ],
  },
  {
    name: "codex-agents-folder-error-ignored",
    claims: ["CX-35"],
    change: {
      kind: "needle",
      file: "harnesses/codex/agents.ts",
      find: "      throw new LoadError(\n",
      replace: "      continue;\n      throw new LoadError(\n",
    },
    mustFail: [
      {
        file: "tests/unit/codex-agents.test.ts",
        title: "CX-35: an agents path that cannot be read as a folder",
      },
    ],
  },
  {
    name: "claude-agents-no-managed",
    claims: ["CC-60"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: '{ scope: "managed", path: join(managedDir(ctx), AGENTS.projectDir) },',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-60: agents load from the managed folder's .claude/agents",
      },
    ],
  },
  {
    name: "claude-agents-farthest-first",
    claims: ["CC-60"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "for (const dir of projectDirs(ctx.cwd)) {",
      replace: "for (const dir of projectDirs(ctx.cwd).reverse()) {",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-60: agents load from the managed folder's .claude/agents",
      },
    ],
  },
  {
    name: "claude-agents-not-recursive",
    claims: ["CC-60"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "if (stats.isDirectory()) files.push(...agentFiles(path, visited));",
      replace: "if (stats.isDirectory()) continue;",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-60: agents load from the managed folder's .claude/agents",
      },
      {
        file: "tests/e2e/claude-agents.test.ts",
        title: "CC-60 CC-62 CC-64: a Claude project agent waits",
      },
    ],
  },
  {
    name: "claude-agents-project-as-user",
    claims: ["CC-60"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: 'roots.push({ scope: "project", path });',
      replace: 'roots.push({ scope: "user", path });',
    },
    mustFail: [
      {
        file: "tests/e2e/claude-agents.test.ts",
        title: "CC-60 CC-62 CC-64: a Claude project agent waits",
      },
    ],
  },
  {
    name: "claude-agents-colon-allowed",
    claims: ["CC-61"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "if (name.includes(AGENTS.nameCharacterRefused))",
      replace: "if (false)",
    },
    mustFail: [
      { file: "tests/unit/claude-agents.test.ts", title: "CC-61: the body is the system prompt" },
    ],
  },
  {
    name: "claude-agents-description-optional",
    claims: ["CC-61"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: 'if (description.kind !== "ok" || !description.value.trim()) {',
      replace: "if (false) {",
    },
    mustFail: [
      { file: "tests/unit/claude-agents.test.ts", title: "CC-61: the body is the system prompt" },
    ],
  },
  {
    name: "claude-agents-glob-as-grep",
    claims: ["CC-62"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: 'Glob: ["find"],',
      replace: 'Glob: ["grep"],',
    },
    mustFail: [
      { file: "tests/unit/claude-agents.test.ts", title: "CC-62: tools map to Pi tools" },
      {
        file: "tests/e2e/claude-agents.test.ts",
        title: "CC-60 CC-62 CC-64: a Claude project agent waits",
      },
    ],
  },
  {
    name: "claude-agents-deny-after-tools",
    claims: ["CC-62"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "for (const tool of mapped) if (!deniedPi.has(tool) && !tools.includes(tool)) tools.push(tool);",
      replace: "for (const tool of mapped) if (!tools.includes(tool)) tools.push(tool);",
    },
    mustFail: [{ file: "tests/unit/claude-agents.test.ts", title: "CC-62: tools map to Pi tools" }],
  },
  {
    name: "claude-agents-deny-only-ignored",
    claims: ["CC-62"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "if (deniedPi.size === 0 && !deniesMcp) return { tools: undefined, unsupported };",
      replace: "return { tools: undefined, unsupported };",
    },
    mustFail: [{ file: "tests/unit/claude-agents.test.ts", title: "CC-62: tools map to Pi tools" }],
  },
  {
    name: "claude-agents-sonnet-family-wrong",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: "sonnet: { family: /^claude-sonnet-",
      replace: "sonnet: { family: /^claude-haiku-",
    },
    mustFail: [
      {
        file: "tests/e2e/subagents.test.ts",
        title: "PI-46 PI-48 CC-63 CX-37 GK-41 AG-60: each harness's model is resolved",
      },
    ],
  },
  {
    name: "claude-agents-alias-pin-ignored",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "ids: pinned ? [pinned] : [],",
      replace: "ids: [],",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-63: a model alias names its Claude family",
      },
    ],
  },
  {
    name: "claude-agents-force-ignored",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "env(AGENT_MODELS.forceEnv) === AGENT_MODELS.forceOn",
      replace: "false",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-63: CLAUDE_CODE_SUBAGENT_MODEL fills in only",
      },
    ],
  },
  {
    name: "claude-agents-inherit-falls-through",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: ": (field ?? fallback);",
      replace: ": field === AGENT_MODELS.inherit ? fallback : (field ?? fallback);",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-63: CLAUDE_CODE_SUBAGENT_MODEL fills in only",
      },
    ],
  },
  {
    name: "claude-agents-settings-env-ignored",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "harnesses/claude/settings.ts",
      find: "if (last !== undefined) return last || undefined;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-63: CLAUDE_CODE_SUBAGENT_MODEL fills in only",
      },
    ],
  },
  {
    name: "claude-agents-project-env-read",
    claims: ["CC-63"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: 'envLayers: ["managed", "user"],',
      replace: 'envLayers: ["managed", "project", "user"],',
    },
    mustFail: [
      { file: "tests/unit/claude-agents.test.ts", title: "CC-63: project settings env blocks" },
    ],
  },
  {
    name: "claude-agents-effort-env-after-field",
    claims: ["CC-64"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "return env(AGENT_EFFORT.overrideEnv) ?? level(field) ?? env(AGENT_EFFORT.defaultEnv);",
      replace:
        "return level(field) ?? env(AGENT_EFFORT.overrideEnv) ?? env(AGENT_EFFORT.defaultEnv);",
    },
    mustFail: [{ file: "tests/unit/claude-agents.test.ts", title: "CC-64: effort becomes" }],
  },
  {
    name: "claude-agents-false-switch-listed",
    claims: ["CC-65"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "if (value === undefined || value === null || value === false) return [];",
      replace: "if (value === undefined || value === null) return [];",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-65: settings a Pi subagent cannot apply",
      },
    ],
  },
  {
    name: "claude-agents-deny-names-ignored",
    claims: ["CC-66"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "else names.add(rule.pattern.trim());",
      replace: "else void rule;",
    },
    mustFail: [
      { file: "tests/unit/claude-agents.test.ts", title: "CC-66: a permissions.deny rule" },
    ],
  },
  {
    name: "claude-agents-prototype-lookup",
    claims: ["CC-62", "CC-64"],
    change: {
      kind: "needle",
      file: "harnesses/claude/agents.ts",
      find: "return Object.hasOwn(record, key) ? record[key] : undefined;",
      replace: "return record[key];",
    },
    mustFail: [
      {
        file: "tests/unit/claude-agents.test.ts",
        title: "CC-62 CC-64: tool, model and effort values named like Object.prototype members",
      },
    ],
  },
  {
    name: "claude-agents-task-alias-ignored",
    claims: ["CC-66"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: '  tools: ["Agent", "Task"],',
      replace: '  tools: ["Agent"],',
    },
    mustFail: [
      { file: "tests/unit/claude-agents.test.ts", title: "CC-66: a permissions.deny rule" },
    ],
  },
  {
    name: "agy-workflow-global-folder",
    claims: ["AG-10", "AG-56"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: 'userDir: "config/global_workflows",',
      replace: 'userDir: "config/workflows",',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-workflows.test.ts",
        title: "AG-10 AG-56: workflows load from the personal folder's .agents/workflows",
      },
    ],
  },
  {
    name: "agy-workflow-no-name-key",
    claims: ["AG-56"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/resources.ts",
      find: "const name = workflow.name ?? entry.slice(0, -WORKFLOWS.extension.length);",
      replace: "const name = entry.slice(0, -WORKFLOWS.extension.length);",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-workflows.test.ts",
        title: "AG-56: the frontmatter name names the command",
      },
      {
        file: "tests/e2e/antigravity-workflows.test.ts",
        title: "AG-57 AG-56: typing /<name> with text",
      },
    ],
  },
  {
    name: "agy-workflow-body-first-part",
    claims: ["AG-56"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/resources.ts",
      find: "body: parts.slice(2).join(WORKFLOWS.separator).trim(),",
      replace: 'body: (parts[2] ?? "").trim(),',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-workflows.test.ts",
        title: "AG-56: the frontmatter name names the command",
      },
    ],
  },
  {
    name: "agy-workflow-no-description-quoting",
    claims: ["AG-56"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/resources.ts",
      find: "return quoted === text ? first : read(quoted);",
      replace: "return first;",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-workflows.test.ts",
        title: "AG-56: an unquoted description holding ': ' still parses",
      },
    ],
  },
  {
    name: "agy-workflow-over-skill",
    claims: ["AG-58"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/resources.ts",
      find: "else if (skills.has(name)) skip(",
      replace: 'else if (skills.has("")) skip(',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-workflows.test.ts",
        title: "AG-58: a skill takes precedence over a workflow",
      },
    ],
  },
  {
    name: "agy-workflow-args-one-newline",
    claims: ["AG-57"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/profile.ts",
      find: 'argumentSeparator: "\\n\\n",',
      replace: 'argumentSeparator: "\\n",',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-workflows.test.ts",
        title: "AG-57: the rendered command is the body",
      },
      {
        file: "tests/e2e/antigravity-workflows.test.ts",
        title: "AG-57 AG-56: typing /<name> with text",
      },
    ],
  },
  {
    name: "agy-agent-root-first",
    claims: ["AG-59"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/agents.ts",
      find: ".reverse()",
      replace: ".slice()",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-agents.test.ts",
        title: "AG-59: agents/<name>.md and agents/<name>/agent.md load one level deep",
      },
    ],
  },
  {
    name: "agy-agent-subagent-false-kept",
    claims: ["AG-60"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/agents.ts",
      find: "if (data[AGENTS.subagentKey] === false)",
      replace: 'if (data[AGENTS.subagentKey] === "no")',
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-agents.test.ts",
        title: "AG-60: disabled: true and subagent: false leave the agent out",
      },
    ],
  },
  {
    name: "agy-agent-tools-without-exclude",
    claims: ["AG-60"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/agents.ts",
      find: "return { tools: excludeDefaults ? tools : undefined, unsupported };",
      replace: "return { tools, unsupported };",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-agents.test.ts",
        title: "AG-60: with excludeDefaultComponents the listed Antigravity tools",
      },
    ],
  },
  {
    name: "agy-agent-tier-case-sensitive",
    claims: ["AG-60"],
    change: {
      kind: "needle",
      file: "harnesses/antigravity/agents.ts",
      find: "const tier = value.trim().toLowerCase();",
      replace: "const tier = value;",
    },
    mustFail: [
      {
        file: "tests/unit/antigravity-agents.test.ts",
        title: "AG-60: model tiers flash, pro and flash_lite",
      },
    ],
  },
  {
    name: "claude-capture-prompt-id-early",
    claims: ["CC-27"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "  out.cwd = data.session.cwd;\n  if (data.prompt) out.prompt_id = data.prompt.id;\n",
      replace:
        "  if (data.prompt) out.prompt_id = data.prompt.id;\n  out.cwd = data.session.cwd;\n",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-27 CC-28 CC-29 CC-32 CC-44 CC-16: a shell turn raises",
      },
    ],
  },
  {
    name: "claude-capture-session-start-model",
    claims: ["CC-28"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: '    model: false,\n    contextWindow: false,\n    effort: false,\n    claims: ["X-26@claude", "CC-28"],',
      replace:
        '    model: true,\n    contextWindow: false,\n    effort: false,\n    claims: ["X-26@claude", "CC-28"],',
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-27 CC-28 CC-29 CC-32 CC-44 CC-16: a shell turn raises",
      },
    ],
  },
  {
    name: "claude-capture-failure-no-effort",
    claims: ["CC-28", "CC-31"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: '    effort: true,\n    claims: ["CC-31", "CC-28"],',
      replace: '    effort: false,\n    claims: ["CC-31", "CC-28"],',
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-31: a failing shell command" },
    ],
  },
  {
    name: "claude-capture-effort-env-everywhere",
    claims: ["CC-27", "CC-44"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "EVENTS[handler.nativeEvent as ClaudeEvent].effort ? effortLevel(data) : undefined;",
      replace: "effortLevel(data);",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-27 CC-28 CC-29 CC-32 CC-44 CC-16: a shell turn raises",
      },
    ],
  },
  {
    name: "claude-capture-mcp-no-source",
    claims: ["X-31@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "{ name: call.mcp.server, source: PAYLOAD.mcpSource }",
      replace: "{ name: call.mcp.server }",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-38 X-31@claude CC-29: an MCP tool" },
    ],
  },
  {
    name: "claude-capture-bash-trailing-newline",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: 'result.text.replace(/\\n+$/, "")',
      replace: "result.text",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-36 X-32@claude: a PreToolUse updatedInput",
      },
    ],
  },
  {
    name: "claude-capture-bash-no-output-text",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: 'result.text === TOOLS.piEmptyOutput ? "" : ',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-35: a PreToolUse allow runs the call",
      },
    ],
  },
  {
    name: "claude-capture-bash-output-expected",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: "noOutputExpected: quietCommand(input.command),",
      replace: "noOutputExpected: false,",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-35: a PreToolUse allow runs the call",
      },
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-30: Bash noOutputExpected" },
    ],
  },
  {
    name: "claude-capture-bash-quiet-by-output",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: "noOutputExpected: quietCommand(input.command),",
      replace: 'noOutputExpected: stdout === "",',
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-30: Bash noOutputExpected" },
    ],
  },
  {
    name: "claude-capture-bash-quiet-pipe",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: "quietSeparators: /&&|\\|\\||;|\\|&?|",
      replace: "quietSeparators: /&&|\\|\\||;|",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-30: Bash noOutputExpected" },
    ],
  },
  {
    name: "claude-capture-bash-quiet-wait",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: '    "unset",\n    "wait",\n',
      replace: '    "unset",\n',
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-30: Bash noOutputExpected" },
    ],
  },
  {
    name: "claude-capture-create-patch",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: "call.pathExisted && original !== null\n            ? writePatch",
      replace: "call.pathExisted || original === null\n            ? writePatch",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-21 CC-22 CC-23 CC-24 CC-25 CC-26 CC-30: Pi's read, write",
      },
    ],
  },
  {
    name: "claude-capture-patch-context",
    claims: ["CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: "patchContext: 3,",
      replace: "patchContext: 4,",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-21 CC-22 CC-23 CC-24 CC-25 CC-26 CC-30: Pi's read, write",
      },
    ],
  },
  {
    name: "claude-capture-grep-pi-paths",
    claims: ["CC-25", "CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: "relative(cwd, resolve(base, file))",
      replace: "file",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-21 CC-22 CC-23 CC-24 CC-25 CC-26 CC-30: Pi's read, write",
      },
    ],
  },
  {
    name: "claude-capture-glob-count-complete",
    claims: ["CC-26", "CC-30"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: "        countIsComplete: !cut,\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-21 CC-22 CC-23 CC-24 CC-25 CC-26 CC-30: Pi's read, write",
      },
    ],
  },
  {
    name: "claude-capture-failure-pi-text",
    claims: ["CC-31"],
    change: {
      kind: "needle",
      file: "harnesses/claude/views.ts",
      find: "const exit = /^(?:([\\s\\S]*)\\n\\n)?Command exited with code (\\d+)$/.exec(result.text);",
      replace: "const exit = null as RegExpExecArray | null;",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-31: a failing shell command" },
    ],
  },
  {
    name: "claude-capture-deny-unworded",
    claims: ["CC-35", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: 'outcome.block = WORDING.toolError(event, view?.name ?? "", reason);',
      replace: "outcome.block = reason;",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-35 CC-33 CC-68: a PreToolUse deny" },
    ],
  },
  {
    name: "claude-capture-exit-2-bare-stderr",
    claims: ["CC-33", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "const reason = stderrReason",
      replace: "const reason = false",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-35 CC-33 CC-68: a PreToolUse deny" },
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-40 X-29@claude CC-68: a Stop hook that always blocks",
      },
    ],
  },
  {
    name: "claude-capture-defer-blocks",
    claims: ["CC-35"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: 'if (reply.values.permissionDecision === "defer") {',
      replace: "if (false) {",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-35: a PreToolUse defer ends the run",
      },
    ],
  },
  {
    name: "claude-capture-string-output-applies",
    claims: ["CC-38"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: ": asRecord(reply.values.updatedToolOutput);",
      replace: ": reply.values.updatedToolOutput;",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-38: an object updatedToolOutput" },
    ],
  },
  {
    name: "claude-capture-post-block-unworded",
    claims: ["CC-39", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: 'case "PostToolUse": {\n      if (reply.effect === "block")\n        outcome.block = WORDING.toolBlocking(',
      replace:
        'case "PostToolUse": {\n      if (reply.effect === "block")\n        outcome.block = (',
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-39 CC-37 CC-68: a PostToolUse block",
      },
    ],
  },
  {
    name: "claude-capture-context-unworded",
    claims: ["CC-37", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "...added.map((text) => WORDING.context(hook, text)),",
      replace: "...added,",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-39 CC-37 CC-68: a PostToolUse block",
      },
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-34 CC-37 CC-68: UserPromptSubmit additionalContext",
      },
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-37 CC-44: SessionStart additionalContext",
      },
    ],
  },
  {
    name: "claude-capture-tool-notes-labelled",
    claims: ["CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "  wordsToolNotes: true,\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-39 CC-37 CC-68: a PostToolUse block",
      },
    ],
  },
  {
    name: "claude-capture-stop-feedback-labelled",
    claims: ["CC-40", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/hooks.ts",
      find: "  stopFeedback: WORDING.stopFeedback,\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-40 X-29@claude CC-68: a Stop hook that always blocks",
      },
    ],
  },
  {
    name: "claude-capture-stop-context-bare",
    claims: ["CC-51", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: "Stop hook additional context: ",
      replace: "",
    },
    mustFail: [
      { file: "tests/e2e/claude-captures.test.ts", title: "CC-51 CC-68: a Stop additionalContext" },
    ],
  },
  {
    name: "claude-capture-plain-stdout-bare",
    claims: ["CC-34", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: 'plainStdoutEvents: ["UserPromptSubmit", "SessionStart"],',
      replace: "plainStdoutEvents: [],",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-34 CC-37 CC-68: UserPromptSubmit additionalContext",
      },
    ],
  },
  {
    name: "claude-capture-session-start-plain-unsourced",
    claims: ["CC-34", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: 'plainStdoutSourced: ["SessionStart"],',
      replace: "plainStdoutSourced: [],",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-34 CC-68: SessionStart plain stdout",
      },
    ],
  },
  {
    name: "claude-capture-session-start-plain-bare",
    claims: ["CC-34", "CC-68"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: 'plainStdoutEvents: ["UserPromptSubmit", "SessionStart"],',
      replace: 'plainStdoutEvents: ["UserPromptSubmit"],',
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-34 CC-68: SessionStart plain stdout",
      },
    ],
  },
  {
    name: "claude-capture-print-end-reason",
    claims: ["CC-32", "X-27@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/profile.ts",
      find: 'printQuit: "other",',
      replace: 'printQuit: "prompt_input_exit",',
    },
    mustFail: [
      {
        file: "tests/e2e/claude-captures.test.ts",
        title: "CC-27 CC-28 CC-29 CC-32 CC-44 CC-16: a shell turn raises",
      },
    ],
  },
  {
    name: "claude-capture-local-before-rules",
    claims: ["CC-4", "X-5@claude"],
    change: {
      kind: "needle",
      file: "harnesses/claude/memory.ts",
      find: "      if (name !== MEMORY.localFile) memoryFile(join(dir, name));",
      replace: "      memoryFile(join(dir, name));",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-resource-captures.test.ts",
        title: "CC-2 CC-3 CC-4 CC-5 CC-7 X-2@claude X-5@claude: launched in pkg/inner",
      },
    ],
  },
  {
    name: "claude-capture-comment-blank-kept",
    claims: ["CC-4"],
    change: {
      kind: "needle",
      file: "harnesses/claude/memory.ts",
      find: "if (afterComment && !line.trim()) continue;",
      replace: "if (false) continue;",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-resource-captures.test.ts",
        title: "CC-2 CC-3 CC-4 CC-5 CC-7 X-2@claude X-5@claude: launched in pkg/inner",
      },
    ],
  },
  {
    name: "claude-capture-command-no-description",
    claims: ["CC-10"],
    change: {
      kind: "needle",
      file: "harnesses/claude/resources.ts",
      find: ": firstParagraph(front.body),",
      replace: ": undefined,",
    },
    mustFail: [
      {
        file: "tests/e2e/claude-resource-captures.test.ts",
        title: "CC-10 X-9@claude: commands load",
      },
    ],
  },
  {
    name: "codex-turn-id-after-cwd",
    claims: ["CX-17"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "    ...(turn ? { turn_id: turnId(data) } : {}),\n    transcript_path: transcript,",
      replace: "    transcript_path: transcript,",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title:
          "CX-17 CX-10 CX-13 X-25@codex X-26@codex X-27@codex: every Codex event of a shell turn",
      },
    ],
  },
  {
    name: "codex-tool-use-id-before-response",
    claims: ["CX-17"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: '        tool_response: call && result ? toolResponse(call, result, view) : "",\n        ...toolUseId,',
      replace:
        '        ...toolUseId,\n        tool_response: call && result ? toolResponse(call, result, view) : "",',
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title:
          "CX-17 CX-10 CX-13 X-25@codex X-26@codex X-27@codex: every Codex event of a shell turn",
      },
    ],
  },
  {
    name: "codex-post-model-request-at-turn-end",
    claims: ["X-25@codex", "CX-10"],
    change: {
      kind: "needle",
      file: "harnesses/codex/profile.ts",
      find: 'moment: "response_end",',
      replace: 'moment: "turn_end",',
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title:
          "CX-17 CX-10 CX-13 X-25@codex X-26@codex X-27@codex: every Codex event of a shell turn",
      },
    ],
  },
  {
    name: "codex-patch-response-raw",
    claims: ["CX-18"],
    change: {
      kind: "needle",
      file: "harnesses/codex/views.ts",
      find: "if (view?.name === TOOLS.applyPatch) return patchResponse(call, result);",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-14 CX-18: Pi write and edit calls reach Codex hooks as apply_patch",
      },
    ],
  },
  {
    name: "codex-patch-added-as-modified",
    claims: ["CX-18"],
    change: {
      kind: "needle",
      file: "harnesses/codex/views.ts",
      find: "const added = call.pathExisted === false;",
      replace: "const added = false;",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-14 CX-18: Pi write and edit calls reach Codex hooks as apply_patch",
      },
    ],
  },
  {
    name: "codex-patch-trailing-newline",
    claims: ["CX-14"],
    change: {
      kind: "needle",
      file: "harnesses/codex/patch.ts",
      find: `\${plusLines(content)}\${END}\`;`,
      replace: `\${plusLines(content)}\${END}\\n\`;`,
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-14 CX-18: Pi write and edit calls reach Codex hooks as apply_patch",
      },
    ],
  },
  {
    name: "codex-no-remote-target-field",
    claims: ["CX-17"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "...(tool.tool_name === TOOLS.applyPatch ? { tool_target_is_remote: false } : {}),",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-14 CX-18: Pi write and edit calls reach Codex hooks as apply_patch",
      },
    ],
  },
  {
    name: "codex-block-text-raw",
    claims: ["CX-19"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "outcome.block = blockedCall(view, outcome.block);",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19: a PreToolUse deny skips the call",
      },
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 CX-33: a PreToolUse hook that exits 2 with stderr blocks",
      },
      {
        file: "tests/oracle/codex-output.test.ts",
        title: "CX-19: the legacy block decision blocks with Codex's block text",
      },
    ],
  },
  {
    name: "codex-block-keeps-period",
    claims: ["CX-19"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: 'const trimmed = reason.replace(/\\.+$/, "");',
      replace: "const trimmed = reason;",
    },
    mustFail: [
      {
        file: "tests/oracle/codex-output.test.ts",
        title: "CX-19: the legacy block decision blocks with Codex's block text",
      },
    ],
  },
  {
    name: "codex-stop-feedback-plain",
    claims: ["X-29@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "outcome.continueWith = hookPrompt(handler, outcome.continueWith);",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 X-29@codex: a Stop block and a Stop exit 2 continue the turn",
      },
      {
        file: "tests/oracle/codex-trust-hash.test.ts",
        title: "X-29@codex: a Stop continuation names the handler by Codex's displayOrder",
      },
    ],
  },
  {
    name: "codex-hook-prompt-unescaped",
    claims: ["X-29@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: 'text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");',
      replace: "text;",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 X-29@codex: a Stop block and a Stop exit 2 continue the turn",
      },
    ],
  },
  {
    name: "codex-events-in-file-order",
    claims: ["X-29@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "const events = [...source.events].sort(([a], [b]) => rank(a) - rank(b));",
      replace: "const events = [...source.events];",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 X-29@codex: a Stop block and a Stop exit 2 continue the turn",
      },
    ],
  },
  {
    name: "codex-display-order-counts-run-handlers",
    claims: ["X-29@codex"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "          const displayOrder = listed++;\n",
      replace: "          const displayOrder = listed;\n",
    },
    mustFail: [
      {
        file: "tests/oracle/codex-trust-hash.test.ts",
        title: "X-29@codex: a Stop continuation names the handler by Codex's displayOrder",
      },
    ],
  },
  {
    name: "codex-tool-context-on-result",
    claims: ["CX-19"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: '  toolContext: "message",\n',
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19: PostToolUse additionalContext reaches the model as its own message",
      },
    ],
  },
  {
    name: "codex-untrusted-project-skills-dropped",
    claims: ["CX-34", "CX-4"],
    change: {
      kind: "needle",
      file: "harnesses/codex/resources.ts",
      find: "const items = [...stack.layers].reverse()",
      replace:
        "const items = stack.layers.filter((layer) => layer.disabledReason === undefined).reverse()",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-4 CX-34 X-8@codex: Pi loads the skills Codex lists",
      },
    ],
  },
  {
    name: "codex-empty-reply-as-text",
    claims: ["CX-17"],
    change: {
      kind: "needle",
      file: "harnesses/codex/hooks.ts",
      find: "last_assistant_message: data.settle?.lastAssistantText || null,",
      replace: "last_assistant_message: data.settle?.lastAssistantText ?? null,",
    },
    mustFail: [
      {
        file: "tests/e2e/codex-captures.test.ts",
        title: "CX-19 CX-17: a PostToolUse decision block replaces what the model reads",
      },
    ],
  },
  {
    name: "imports-bundled-default-on",
    claims: ["CX-4", "GK-3"],
    change: {
      kind: "needle",
      file: "imports.ts",
      find: "store.items[key] ?? (isBundled ? bundled : true)",
      replace: "store.items[key] ?? true",
    },
    mustFail: [
      {
        file: "tests/e2e/bundled-skills.test.ts",
        title: "CX-4 GK-3 GK-80: skills Codex keeps in $CODEX_HOME/skills/.system",
      },
    ],
  },
  {
    name: "codex-system-root-not-bundled",
    claims: ["CX-4"],
    change: {
      kind: "needle",
      file: "harnesses/codex/resources.ts",
      find: "SYSTEM_SCAN, seen, true)",
      replace: "SYSTEM_SCAN, seen)",
    },
    mustFail: [
      {
        file: "tests/e2e/bundled-skills.test.ts",
        title: "CX-4 GK-3 GK-80: skills Codex keeps in $CODEX_HOME/skills/.system",
      },
    ],
  },
  {
    name: "grok-bundled-root-not-bundled",
    claims: ["GK-3", "GK-80"],
    change: {
      kind: "needle",
      file: "harnesses/grok/resources.ts",
      find: "join(home, SKILLS.managedDir)],\n      bundled: true,",
      replace: "join(home, SKILLS.managedDir)],\n      bundled: false,",
    },
    mustFail: [
      {
        file: "tests/e2e/bundled-skills.test.ts",
        title: "CX-4 GK-3 GK-80: skills Codex keeps in $CODEX_HOME/skills/.system",
      },
    ],
  },
  {
    name: "imports-skill-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "if (selection.on(item.key, item.bundled)) return true;",
      replace: "if (selection.on(item.key, item.bundled) || !item.bundled) return true;",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-command-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "if (!selection.on(item.key, false)) {",
      replace: "if (false) {",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-rule-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "if (!selection.on(ruleKey(rule.path), false)) {",
      replace: "if (false) {",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-hook-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "hooks/engine.ts",
      find: "if (!selection.on(hookKey(handler), false)) off.push(handler);",
      replace: "if (false) off.push(handler);",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-agent-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "agents.ts",
      find: "if (!selection.on(agentKey(agent.path), false)) {",
      replace: "if (false) {",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-nested-skill-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "if (!selection.on(skillKey(skill.path), false)) continue;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-nested-rule-off-ignored",
    claims: [],
    change: {
      kind: "needle",
      file: "sources.ts",
      find: "if (!selection.on(ruleKey(rule.path), false)) continue;",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
      },
    ],
  },
  {
    name: "imports-nested-items-unlisted",
    claims: [],
    change: {
      kind: "needle",
      file: "harnesses/claude/index.ts",
      find: "  inventoryOnAccess: claudeOnAccessInventory,\n",
      replace: "",
    },
    mustFail: [
      {
        file: "tests/e2e/import-toggles.test.ts",
        title: "each skill, command, rule, hook and agent turned off in /rosetta imports",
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
