# rosetta-pi

A [Pi](https://pi.dev) extension that loads Claude Code, Codex, and Antigravity configuration into
Pi and adds session goals and session import.

## Install

```sh
pi install git:github.com/scottdraper8/rosetta-pi
```

## Rules

Rules are added to the system prompt in a `rosetta-rules` section. Project rules load once the
project is trusted, from each directory between the repository root and the working directory.

| Source      | Files                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------- |
| Claude Code | `.claude/CLAUDE.md`, `.claude/rules/*.md`, `~/.claude/CLAUDE.md`, `~/.claude/rules/*.md`   |
| Codex       | `$CODEX_HOME/AGENTS.override.md` or `$CODEX_HOME/AGENTS.md` (default `~/.codex`)           |
| Antigravity | `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md`, `.agent/rules/*.md`, `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/GEMINI.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/rules/*.md` |

Each rule follows its trigger:

| Trigger                                    | Handling                                                     |
| ------------------------------------------ | ------------------------------------------------------------ |
| `always_on`, or no trigger                 | Included in the prompt                                       |
| `model_decision`                           | Listed with its description and path                         |
| `glob` (Antigravity `globs`, Claude `paths`) | Listed, and attached to the first matching `read`, `edit`, or `write` result in a session |
| `manual`                                   | Registered as `/rule-<name>`, which places the rule in the editor |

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
- Goal state is published on the `rosetta:goal` event channel and as the `rosetta-goal` status,
  whose text (for example `goal active 4m 12s`) updates when the displayed time changes.

### Goal import sources

| Source      | Goal                                                                          |
| ----------- | ----------------------------------------------------------------------------- |
| Codex       | `goals_1.sqlite`, with `state_5.sqlite` for the thread directory and rollout   |
| Claude Code | The last `/goal <condition>` in transcripts under `~/.claude/projects/<repository>`; a later `/goal clear` marks it cancelled; elapsed time is estimated |
| Antigravity | A `~/.gemini/antigravity/brain` conversation whose plan or task list links into the repository; the plan's first heading is the objective and `task.md` checkboxes give progress; elapsed time is estimated |

Importing opens a new Pi session seeded with the source conversation and attaches the goal to it.
A repository scope covers the repository root and its subdirectories; outside a repository the
scope is the working directory itself.

## Session import

`/import-session list [codex|claude|antigravity]` lists recent sessions.
`/import-session load <provider> <id-or-jsonl>` opens a new Pi session with the last 40 text turns,
each capped at 8000 characters, with tool calls summarized as `[tool call omitted]` and credentials
redacted. The import note records the full transcript path.

## Other commands

- `/rosetta` lists loaded rules, added skill and prompt directories, and MCP server names
  configured for Claude Code, Codex, or Antigravity, marking which are present in Pi.
- `/exit`, `/clear`, and `/reasoning <level>` exit Pi, start a new session, and set the thinking
  level.

## Development

Requires Node.js 22.19 or later, pnpm 12.18.0, pre-commit 4.7.0, and unstale.

```sh
pnpm install
pre-commit install
pnpm run check
```

`pnpm run check` runs the policy check, Biome, and the TypeScript compiler. `pre-commit run
--all-files` runs those plus gitleaks, actionlint, markdownlint, and the unstale advisory check.

## Release

Pushing a `vX.Y.Z` tag that matches `package.json` and points at a commit on `main` publishes the
package to npm with provenance through npm trusted publishing. The repository is registered as the
package's trusted publisher on npmjs.com before the first tag.

## License

[AGPL-3.0-only](LICENSE)
