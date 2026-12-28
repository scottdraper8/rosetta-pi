# Roadmap

## Grok Build: runs blocked by the Free plan's usage limit

Rosetta's Grok support is checked against recorded `grok -p` runs. The Free plan ran out before
these were recorded; they need Premium, an organization plan or an API key:

- Hook scenarios: a PostToolUse `continue: false`, a Stop hook exiting 2, and a UserPromptSubmit
  `continue: false`.
- Command placeholders on the daemon route (whether `${ARGUMENTS}`, `${1}` and `$100` stay literal).
- Where the daemon route stores goal state, for goal import.
- Subagent spawns: the `spawn_subagent` schema, and what a child gets from an unknown `tools`
  entry, `disallowedTools`, a `[subagents.models]` pin and a mismatched file name.
- Whether rule frontmatter reaches the model (today inferred from `grok inspect` sizes).
- Whether a reply cut at the output limit fires StopFailure or completes.

These need no model quota and can be recorded with `grok inspect` now: project against user agent
precedence, user against bundled agents, other built-in and profile names, `~/.claude/agents`, and
numeric agent names.

`scripts/capture/grok.ts` moved onto the shared capture module and has not been re-run against the
binary since.

## Antigravity: no recorded runs

Antigravity support rests on agy 1.6.4's docs and binary. Recording real agy runs (hooks, rules,
skills, workflows, agents and goal import) needs a signed-in agy account.

## Claude Code and Codex: unrecorded cases

Claude Code 2.1.358 and Codex 0.180.0 support is checked against recorded runs. These cases are
not recorded yet:

- Claude Code: the wording of SessionStart plain stdout and of added context from PreToolUse and
  failed-tool hooks, and Bash `noOutputExpected` beyond a `touch` run.
- Codex: whether `"` is escaped in a Stop continuation's `hook_run_id`, and the block text for tools
  other than Bash and apply_patch (taken from the Codex source).
