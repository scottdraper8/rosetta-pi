# rosetta-pi

A [Pi](https://pi.dev) extension that loads Claude Code, Codex, and Antigravity configuration into
Pi and adds session goals and session import.

## Install

```sh
pi install git:github.com/scottdraper8/rosetta-pi
```

## Rules

Rules are added to the system prompt in a `rosetta-rules` section. Project rules load once the
project is trusted, from each directory between the repository root and the working directory. A
file reached by more than one path, or with the same text as an earlier rule, loads once.

| Source      | Files                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------- |
| Claude Code | `.claude/CLAUDE.md`, `.claude/rules/*.md`, `~/.claude/CLAUDE.md`, `~/.claude/rules/*.md`   |
| Codex       | `$CODEX_HOME/AGENTS.override.md` or `$CODEX_HOME/AGENTS.md` (default `~/.codex`)           |
| Antigravity | `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md`, `.agent/rules/*.md`, `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/GEMINI.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/rules/*.md` |

Each rule follows its trigger:

| Trigger                                    | Handling                                                     |
| ------------------------------------------ | ------------------------------------------------------------ |
| `always_on`, or no trigger                 | Included in the prompt, up to 40,000 characters in total; a rule that does not fit is replaced by its path |
| `model_decision`                           | Listed with its description and path                         |
| `glob` (Antigravity `globs`, Claude `paths`) | Listed, and attached to the first matching `read`, `edit`, or `write` result in a session |
| `manual`, or Antigravity `glob` with no `globs` | Registered as `/rule-<name>`, which places the rule in the editor, followed by any arguments |

## Skills and prompt templates

Skill directories: `.claude/skills`, `.agent/skills`, `~/.claude/skills`, `$CODEX_HOME/skills`,
`~/.gemini/config/skills`, and `~/.gemini/antigravity/skills`. Prompt template directories:
`.claude/commands`, `~/.claude/commands`, and `$CODEX_HOME/prompts`. Pi loads both through its
resource discovery.

## Goals

A goal belongs to one Pi session and is stored at `~/.pi/agent/rosetta/goals/<session-id>.json`.

| Command                   | Effect                                                            |
| ------------------------- | ----------------------------------------------------------------- |
| `/goal`                   | Shows the goal, status, and elapsed time                          |
| `/goal set <objective>`   | Sets or replaces the goal, resets the timer, and starts work       |
| `/goal set`               | Asks the model to choose the goal                                 |
| `/goal pause`, `/goal resume`, `/goal cancel` | Change the status                              |
| `/goal import`            | Imports a goal for this repository from Codex, Claude Code, or Antigravity |

- The model's `goal` tool supports `get`, `set`, `pause`, `resume`, and `complete`.
- While a goal is active, Pi continues automatically when a run ends. The goal pauses after three
  continuations without a successful tool call, after 25 continuations without a user message, on
  an interrupted run, and on a run that ends in an error.
- Elapsed time accrues while the goal is active and the session is open. A heartbeat every minute
  bounds the time recorded across a crash.
- Goal state is published on the `rosetta:goal` event channel as `{ status, usedSeconds,
  activeSince }` (or `null` when there is no goal or the session shuts down), and as the
  `rosetta-goal` status, whose text (for example `goal active 4m 12s`) updates when the displayed
  time changes. An event on `rosetta:goal:request` republishes the current state.

### Goal import sources

| Source      | Goal                                                                          |
| ----------- | ----------------------------------------------------------------------------- |
| Codex       | `goals_1.sqlite`, with `state_5.sqlite` for the thread directory and rollout   |
| Claude Code | The last `/goal <condition>` in each of the 60 most recently modified transcripts under `~/.claude/projects` for the repository and its subdirectories; a later `/goal clear` (or `stop`, `off`, `reset`, `none`, `cancel`) marks it cancelled, and a later non-assistant line reporting the goal achieved, met, completed, or satisfied marks it complete; elapsed time is estimated |
| Antigravity | A conversation in `~/.gemini/antigravity/brain` or `~/.gemini/antigravity-cli/brain` whose plan, task list, or metadata references the repository; the first heading of `implementation_plan.md` (or `task.md`) is the objective, `task.md` checkboxes give progress, and a task list with every box checked marks it complete; elapsed time is estimated |

Importing opens a new Pi session seeded with the source conversation and attaches the goal to it.
A repository scope covers the repository root and its subdirectories; outside a repository the
scope is the working directory itself.

## Session import

`/import-session list [codex|claude|antigravity]` lists the 20 most recent sessions.
`/import-session load <provider> <id-or-jsonl>` opens a new Pi session with the last 40 user and
assistant text turns, each capped at 8000 characters. Tool calls and tool results are omitted and
marked `[tool call omitted]`. The import note records the source working directory and the full
transcript path. Antigravity sessions are read from Antigravity CLI transcripts in
`~/.gemini/antigravity-cli/brain`, whose format is undocumented. `/import-session help` shows the
usage.

## Other commands

- `/rosetta` places a report in the editor: loaded rules, added skill and prompt directories, and
  the names of MCP servers configured for Claude Code, Codex, or Antigravity, marking which are
  present in Pi.
- `/exit`, `/clear`, and `/reasoning <level>` exit Pi, start a new session, and set the thinking
  level.

## Development

Requires Node.js 22.19 or later, pnpm 12.18.0, pre-commit 4.7.0, and unstale.

```sh
pnpm install
pre-commit install
pnpm run check
```

`pnpm run check` runs the policy check, Biome, markdownlint, and the TypeScript compiler.
`pre-commit run --all-files` runs those plus the unstale advisory check, gitleaks, actionlint, and
the standard pre-commit file checks.

## Release

Pushing a `vX.Y.Z` tag that matches `package.json` and points at a commit on `main` publishes the
package to npm with provenance through npm trusted publishing. The repository is registered as the
package's trusted publisher on npmjs.com before the first tag.

## License

[AGPL-3.0-only](LICENSE)
