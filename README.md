# rosetta-pi

A [Pi](https://pi.dev) extension that loads Claude Code, Codex, Antigravity, and Grok Build
configuration into Pi (rules, skills, prompt templates, and hooks) and adds session goals.

## Install

```sh
pi install git:github.com/scottdraper8/rosetta-pi
```

## Rules

Rules are added to the system prompt in a `rosetta-rules` section. Project rules load once the
project is trusted, from each directory between the repository root and the working directory.

| Source      | Files                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------- |
| Claude Code | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, `.claude/rules/*.md`, `~/.claude/CLAUDE.md`, `~/.claude/rules/*.md` |
| Codex       | `$CODEX_HOME/AGENTS.override.md` or `$CODEX_HOME/AGENTS.md` (default `~/.codex`)           |
| Antigravity | `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md`, `.agent/rules/*.md`, `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/GEMINI.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/rules/*.md` |
| Grok Build  | `AGENT.md`, `.grok/rules/*.md`, `$GROK_HOME/rules/*.md` (default `~/.grok`)               |

Pi itself loads `~/.pi/agent/AGENTS.md` and, in each directory from the working directory up, the
first of `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md`. A rule is left out when its file is one
of those, when its text matches one of them, or when its text matches an earlier rule. Text is
compared after normalizing line endings, trailing spaces, and blank lines.

Each rule follows its trigger:

| Trigger                                    | Handling                                                     |
| ------------------------------------------ | ------------------------------------------------------------ |
| `always_on`, or no trigger                 | Included in the prompt                                       |
| `model_decision`                           | Listed with its description and path                         |
| `glob` (Antigravity `globs`, Claude `paths`) | Listed, and attached to the first matching `read`, `edit`, or `write` result in a session |
| `manual`, or Antigravity `glob` with no `globs` | Registered as `/rule-<name>`, which places the rule in the editor, followed by any arguments |

Antigravity files in `rules/` directories need a valid `trigger` in their frontmatter, as in
Antigravity; files without one are skipped.

## Skills and prompt templates

| Source      | Skills                                                        | Prompt templates                       |
| ----------- | ------------------------------------------------------------- | -------------------------------------- |
| Claude Code | `.claude/skills`, `~/.claude/skills`                          | `.claude/commands`, `~/.claude/commands` |
| Codex       | `$CODEX_HOME/skills`, `/etc/codex/skills`                     | `$CODEX_HOME/prompts`                  |
| Antigravity | `.agent/skills`, `~/.gemini/config/skills`, `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`, `~/.gemini/antigravity/skills` | |
| Grok Build  | `.grok/skills`, `$GROK_HOME/skills`                           | `.grok/commands`, `$GROK_HOME/commands` |

Pi loads `.agents/skills` and `~/.agents/skills`, which Codex, Antigravity, and Grok Build also
read, on its own. Project directories are read from the working directory up to the repository
root, before the user directories. Rosetta passes Pi each skill and prompt file it finds, leaving out
a file reached by a second path or with the same text as a file Pi or Rosetta already loads. Pi
reports two different files that share a name as a collision and keeps the first.

## Hooks

Rosetta runs the command hooks configured for each harness at the matching Pi events. Project hook
files load once the project is trusted.

| Source      | Files                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`; skipped when `disableAllHooks` is true |
| Codex       | `/etc/codex/hooks.json`, `$CODEX_HOME/hooks.json`, `.codex/hooks.json`; skipped when `[features] hooks = false` |
| Grok Build  | `$GROK_HOME/hooks/*.json`, `.grok/hooks/*.json`                                              |
| Antigravity | `~/.gemini/config/hooks.json`, `.agents/hooks.json`; groups with `enabled: false` are skipped |

| Hook event                                       | Pi event                 | Effect                                                    |
| ------------------------------------------------ | ------------------------ | --------------------------------------------------------- |
| `SessionStart`                                   | `session_start`          | Context is added to the system prompt                     |
| `UserPromptSubmit`                               | `input`                  | Blocks the prompt, or adds context to the run             |
| `PreToolUse`                                     | `tool_call`              | Denies, asks for confirmation, rewrites the input, or adds context to the result |
| `PostToolUse`, `PostToolUseFailure`              | `tool_result`            | Adds feedback or context to the result, replaces it, or stops the agent |
| `Stop`                                           | `agent_before_settle`    | Keeps the agent working with the hook's feedback, up to 8 times per prompt |
| `PreCompact`                                     | `session_before_compact` | Cancels a manual or threshold compaction                  |
| `PostCompact`, `SessionEnd`, `StopFailure`, `Interrupt` (Grok Build `StopCancelled`) | `session_compact`, `session_shutdown`, `agent_before_settle`, `agent_settled` | Runs the command |
| Codex `PreModelRequest`/`PostModelRequest`, Antigravity `PreInvocation`/`PostInvocation` | `turn_start`, `turn_end` | Runs the command |

- Each hook receives the JSON input its harness sends, with tool names and arguments in that
  harness's vocabulary:

  | Pi tool | Claude Code      | Codex         | Grok Build                    | Antigravity |
  | ------- | ---------------- | ------------- | ----------------------------- | ----------- |
  | `bash`  | `Bash`           | `Bash`        | `run_terminal_command`        | `run_command` (`CommandLine`) |
  | `read`  | `Read`           | `read`        | `read_file` (`target_file`)   | `read_file` (`Path`, `StartLine`, `EndLine`) |
  | `write` | `Write`          | `apply_patch` | `search_replace` with an empty `old_string` | `write_file` (`Path`, `Content`) |
  | `edit`  | `Edit`, `MultiEdit` | `apply_patch` | `search_replace`, once per edit | `edit_file` (`Path`, `Target`, `Replacement`, or `Edits`) |
  | `grep`  | `Grep`           | `grep`        | `grep`                        | `grep`      |
  | `find`  | `Glob`           | `find`        | `find`                        | `find`      |
  | `ls`    | `LS`             | `ls`          | `list_dir` (`target_directory`) | `ls`      |

  Other tools keep Pi's name and input. Arguments Pi has no value for, such as Grok Build's
  `description` or Antigravity's `WaitMsBeforeAsync`, are left out.
- Matchers follow each harness. Claude Code and Codex treat a plain name list as exact names and
  anything else as a regular expression. Grok Build does the same for names made of letters, digits,
  `_`, and `|`, and also accepts the Claude Code names it aliases, so `Edit` matches
  `search_replace`. Antigravity matches the whole tool name against a regular expression.
- Exit codes and output follow each harness: exit 2 blocks for Claude Code, Codex, and Grok Build,
  and Antigravity hooks answer with a JSON `decision`.
- Claude Code `if` conditions are honored. `http`, `prompt`, `agent`, and `mcp_tool` handlers, and
  events Pi has no counterpart for, are listed by `/rosetta` and not run.
- A Grok Build command with no spaces or shell characters is a path relative to the hook file's
  directory.
- Claude Code and Codex hooks run in the working directory, Grok Build hooks in the repository root,
  and Antigravity hooks in the directory that holds their `hooks.json`. `CLAUDE_PROJECT_DIR` is set
  to the repository root, and Grok Build hooks also get the `GROK_*` variables. A failing hook does
  not block anything, and its first failure in a session is reported.
- An identical command registered for the same event in more than one place, in one harness or
  across harnesses, runs once, in the format of the first source in the table above.

## Goals

A goal belongs to one Pi session and is stored at `~/.pi/agent/rosetta/goals/<session-id>.json`.

| Command                   | Effect                                                            |
| ------------------------- | ----------------------------------------------------------------- |
| `/goal`                   | Shows the goal, status, and elapsed time                          |
| `/goal set <objective>`   | Sets or replaces the goal, resets the timer, and starts work       |
| `/goal set`               | Asks the model to choose the goal                                 |
| `/goal pause`, `/goal resume`, `/goal cancel` | Change the status                              |
| `/goal import`            | Imports a goal for this repository from Codex, Claude Code, Antigravity, or Grok Build |

- The model's `goal` tool supports `get`, `set`, `pause`, `resume`, and `complete`.
- While a goal is active, Pi continues automatically when a run ends, so an active goal always has
  the agent working. The goal pauses after three consecutive continuations without a successful
  tool call, after 25 continuations, on an interrupted run, on a run that ends in an error, and
  whenever the agent stops without continuing. A user message, `/goal set`, and `/goal resume`
  reset both counts.
- A goal that was active when its session closed is paused when the session reopens.
- Elapsed time accrues while the goal is active and the session is open. A heartbeat every minute
  bounds the time recorded across a crash.
- Goal state is published on the `rosetta:goal` event channel as `{ status, usedSeconds,
  activeSince }` (or `null` when there is no goal or the session shuts down), and as the
  `rosetta-goal` status, whose text (for example `goal active 4m 12s`) updates when the displayed
  time changes. An event on `rosetta:goal:request` republishes the current state.

### Goal import sources

| Source      | Goal                                                                          |
| ----------- | ----------------------------------------------------------------------------- |
| Codex       | `goals_1.sqlite`, with `state_5.sqlite` for the thread directory and rollout; `complete` marks it complete and `budget_limited`, also terminal in Codex, cancelled |
| Claude Code | The last `/goal <condition>` in each of the 60 most recently modified transcripts under `~/.claude/projects` for the repository and its subdirectories; a later `/goal clear` (or `stop`, `off`, `reset`, `none`, `cancel`) marks it cancelled; elapsed time is estimated |
| Grok Build  | `goal/state.json` in each session under `$GROK_HOME/sessions` for the repository and its subdirectories |
| Antigravity | A conversation in `~/.gemini/antigravity/brain` or `~/.gemini/antigravity-cli/brain` whose plan, task list, or metadata references the repository; the first heading of `implementation_plan.md` (or `task.md`) is the objective, `task.md` checkboxes give progress, and a task list with every box checked marks it complete; elapsed time is estimated |

Importing attaches the goal and its elapsed time to the current session, paused; `/goal resume`
starts work on it. The goal
records where the source conversation is stored, and the `goal` tool reports that path to the
model. A repository scope covers the repository root and its subdirectories; outside a repository the
scope is the working directory itself.

## Other commands

- `/rosetta` opens a panel showing whether project sources are loaded, the loaded and skipped
  rules, the skill and prompt directories with the duplicates left out, the hooks and which of them
  run, and the names of MCP servers configured for Claude Code, Codex, Antigravity, or Grok Build,
  marking which are present in Pi. Arrow keys scroll it and Escape closes it.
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
