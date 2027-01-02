# Rosetta behavior reference

What Rosetta loads from each harness and how it differs from the harness itself.

## Harnesses and target versions

Rosetta is one engine that knows Pi and one adapter per harness that knows that harness. Each
adapter follows a specific upstream release, recorded as its `target` and shown by `/rosetta status`:

| Harness | Label in Rosetta | Target | Vendor docs read |
| --- | --- | --- | --- |
| Claude Code | Claude Code | Claude Code 2.1.358 | 2026-12-28 |
| Codex | Codex | Codex CLI `rust-v0.180.0` (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`) | 2026-12-27 |
| Grok Build | Grok Build | Grok Build 2.0.30 (unified), daemon route | 2026-12-28 |
| Antigravity | Antigravity | Antigravity CLI (agy) 1.6.4 | 2026-12-28 |

The harnesses are registered in the order Claude Code, Codex, Grok Build, Antigravity. That order decides
which copy wins when rules, skills, commands or hooks are deduplicated, the order of rules within a
scope, and the order in which harnesses run gating hooks.

## Project trust

Project hooks, skills, commands and agents from other harnesses run commands or add
instructions, so Rosetta loads them only when the project is trusted. Rosetta makes this decision
itself:

1. Pi's saved trust decision for the working directory, when Pi has one.
2. Otherwise Rosetta's own saved answer, stored in `<agent dir>/rosetta/trust.json` (Pi's agent
   directory, `~/.pi/agent` unless `PI_CODING_AGENT_DIR` is set). Answers are keyed by the
   repository: the nearest ancestor of the working directory that contains `.git`, or the
   directory itself outside a repository.
3. Otherwise the project is undecided, which gates the same things as untrusted.

Pi's automatic trust (`ctx.isProjectTrusted()`) is not consulted for this decision. Pi treats a
folder as trusted without asking when it has none of Pi's own trust-requiring files
(`.pi/settings.json`, `.pi/mcp.json`, `.pi/extensions`, `.pi/skills`, `.pi/prompts`, `.pi/themes`,
`.pi/SYSTEM.md`, `.pi/APPEND_SYSTEM.md`, or a project `.agents/skills`), so a repository that holds
only `.claude/`, `.codex/`, `.grok/` or `.agents/rules` files is trusted by Pi with no prompt.

The decision gates project-scope hooks, skill folders, command folders and agents. It also
gates hooks that the harness itself withholds until a folder is trusted: in sessions with a UI,
every Claude Code settings hook (user and managed ones included), and every Grok hook outside
`managed_config.toml` and `/etc/grok/requirements.toml` unless Grok's folder trust is off or Pi was
started in `$HOME` or a filesystem root. Rules and context files are not gated: like
Pi's own `AGENTS.md` and `CLAUDE.md`, they load whatever the trust state.

When the project is undecided, Pi has a UI, and something is withheld, Rosetta asks once at session
start: "Trust this project for other harnesses' hooks, skills, commands, and agents?", listing up
to twelve withheld hooks, skill folders, commands and agents. The answer is saved for the
repository. Without a UI nothing is asked and gated content stays off. `/rosetta trust` and
`/rosetta untrust` change the saved answer; Pi's own saved decision still takes precedence, and
Rosetta says so. Hooks and agents follow a changed decision at once; skills and commands are
discovered at session start and on `/reload`.

Each harness's own switches apply on top of Rosetta's decision and are always honored; they are
listed under [Hook sources](#hook-sources-and-switches).

## Choosing what loads

`/rosetta` lists every skill, command, rule, hook and agent Rosetta found, with its harness,
scope and file, and turns each on or off. Its first row, provider-bundled skills, covers the skills
a harness's vendor ships with it: `$CODEX_HOME/skills/.system`, `$GROK_HOME/bundled/skills` and
`$GROK_HOME/managed-skills` (the `goal` and `loop` skills Grok pulls for the signed-in account). They
are off unless that row is on; everything else is on unless turned off. Rosetta goes by folder, as
Codex and Grok do: they list any skill in `.system` or `bundled/skills` as bundled, one placed there
by hand included. Codex also clears `.system` whenever the skills embedded in it change, so a skill
kept there does not last. Claude Code's bundled skills and Antigravity's built-in skills are inside
those programs and are never listed.

Rules and skills in a subfolder that Claude Code loads once a file there is used are listed as
well, with the folder they wait for. They are found by searching up to 5,000 folders below the
working directory, leaving out hidden folders and `node_modules`; the list says so when the search
stopped early. Skills synced from claude.ai into `~/.claude/skills/synced` are neither loaded nor
listed: how they are laid out there is not recorded, and nothing known tells your own from
Anthropic's.

Choices are kept in `<agent dir>/rosetta/imports.json` as `{"bundled": true, "items": {"<key>":
false}}`, holding only settings that differ from the default. A skill, command, rule or agent key is
its kind and real path, such as `skill:/home/me/.codex/skills/.system/imagegen/SKILL.md`; a hook key
adds the harness and a hash of its event, matcher and handler as declared, so editing a hook makes
it a new item. Something turned off is skipped before the trust check, so it never prompts for trust,
and `/rosetta status` lists it as turned off in `/rosetta`. Hooks and agents follow a change at
once; skills and commands on `/reload`, which `/rosetta` runs when it closes. Without a UI,
`/rosetta` prints the list and its on or off state.

## Rules

Rules and context files are added to the system prompt in a `rosetta-rules` section, ordered by
scope (managed, user, project), then by harness, then in each harness's own order.

| Harness | User files | Project files |
| --- | --- | --- |
| Claude Code | `CLAUDE.md` and `rules/**/*.md` in `$CLAUDE_CONFIG_DIR` or `~/.claude` | In the working directory and every ancestor except the filesystem root, outermost first: `CLAUDE.md`, `.claude/CLAUDE.md`, `.claude/rules/**/*.md` in path order, `CLAUDE.local.md`. `AGENTS.md` and `.claude/AGENTS.md` are read when none of the `CLAUDE` files exist, or as the `instructionFiles` option in Claude's plugin settings selects. |
| Codex | `$CODEX_HOME/AGENTS.override.md`, else `$CODEX_HOME/AGENTS.md` (the first that is not empty; `CODEX_HOME` defaults to `~/.codex`) | Left to Pi, which reads `AGENTS.override.md` and `AGENTS.md` itself |
| Grok Build | `Agents.md`, `Claude.md`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENT.md`, `AGENTS.md` and `rules/*.md` in `$GROK_HOME` (default `~/.grok`), and `[paths] extra_rule_dirs` from its `config.toml` | The same six names and `.grok/rules/*.md` in each directory from the repository root down to the working directory (only the working directory outside a repository or when `core.worktree` moves the work tree), skipping files the repository's `.gitignore` ignores; a rule loads without its YAML frontmatter |
| Antigravity | `GEMINI.md`, `AGENTS.md`, `config/GEMINI.md`, `config/AGENTS.md` and `config/rules/*.md` in `~/.gemini` | In each directory from the repository root down to the working directory: `AGENTS.md`, `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, and `rules/*.md` in `.agents`, `.agent`, `_agents` and `_agent` |

Claude Code also loads `CLAUDE.md` from the platform's managed settings folder and the `claudeMd`
value of managed settings files, ahead of user files. Claude Code files have their `@path` imports
expanded (four levels deep) and their HTML comments removed with the blank lines after them, and
`claudeMdExcludes` applies except to managed files. An import from a project file that leads outside
the working directory, or a project rule symlinked outside it, loads when Claude Code's
`~/.claude.json` records approval for the project and is skipped when it records a decline.
Otherwise Rosetta asks once per Pi process with Claude Code's dialog when Pi has a UI, and skips the
import and reports it when Pi has none.
A Claude rule with `paths` frontmatter is a glob rule whose
patterns are relative to the folder that holds `.claude` (the working directory for user rules); a
rule whose frontmatter does not parse always applies. An Antigravity rule needs frontmatter with a
`trigger` of `always_on`, `model_decision`, `glob` or `manual`; any other file in a `rules` folder
is skipped and reported. Its `globs` (else `glob`) are split on commas and tested against the
absolute path and the file name. A global Antigravity `GEMINI.md` or `AGENTS.md` loses its
frontmatter in the injected text when the frontmatter parses and keeps it as written when it does
not. One that resolves, through symlinks, to a project context file or an `always_on` project rule
is skipped, so the project copy loads, as Antigravity does. Antigravity's repository root is the
nearest of the working directory and up to 20 of its parents, taken without resolving symlinks
(starting from `$PWD` when it names the same folder), that holds a `.git` folder with a `HEAD`, a
`.git` file, `.hg`, `.repo` or `.jj`.

A `.gemini/config.json` at the repository root (the working directory outside a repository) may
name a personal Antigravity folder in `personal_customization_dir`; its first `{user}` becomes
`$USER` (`USERNAME` on Windows, else the account name), and the path is resolved from that root.
The `AGENTS.md`, `GEMINI.md`, `rules/*.md` and `skills` of the `.agents` folder inside it load as
project customizations, its skills ahead of the project's own.

| Trigger | Handling |
| --- | --- |
| Always (context files, Codex and Grok files, Claude rules without `paths`, Antigravity `always_on`) | The full text is in the prompt |
| `model_decision` (Antigravity) | Listed with its description and path for the model to read when relevant |
| Glob (Claude `paths`, Antigravity `glob`) | Listed with its patterns, and its text is appended to the first successful `read`, `edit` or `write` result in the session whose path matches. An Antigravity glob rule without patterns never matches. |
| `manual` (Antigravity) | Registered as `/rule-<name>`, which places the rule's text in the editor, followed by any arguments |

Claude Code also loads instructions below the working directory on demand. When a `read`, `write`
or `edit` succeeds on a file in a subdirectory, or a `bash` command views one file the way Claude
Code counts as a read (`cat`, `nl`, `bat`, `batcat`, `head`, `tail`, `sed -n 'X,Yp'`, `grep`,
`egrep`, `fgrep` or `rg` on one file, with no pipes or redirects, printing some of its text), each
directory from the working directory's child down to the file's own contributes its `CLAUDE.md`,
`CLAUDE.local.md` and the `.claude/rules` files that apply to the file. A `read` also brings that
directory's `AGENTS.md` when `AGENTS.md` is in use and the directory has no `CLAUDE` file, and any
access brings the matching `paths` rules. The text is appended to that tool result once per file
per session, each file cut to its first 40,000 characters with a note to read the rest. With a
context window of 1M tokens or more the limit is 200,000 on Claude Opus 4.6 and Sonnet 4.6 and
150,000 on other models. `/rosetta status` lists what loaded.

Skills in a subdirectory's `.claude/skills` load the same way once the project is trusted: the first
access below the working directory lists them in that tool result, they join Pi's skill list from
the next prompt, and they run as `/<name>` or `/skill:<name>`. A skill whose name is already taken
is listed as `/<dir>:<name>`, with its folder in the description and an instruction to use it for
that folder's files. The session records what loaded, so `/reload` loads it again.

## Skills and commands

Rosetta hands Pi the skill files it finds; Pi then lists them like its own. Each harness's folders
are scanned with that harness's rules, in its precedence order:

| Harness | Skill folders, in order | How deep |
| --- | --- | --- |
| Claude Code | `.claude/skills` in the platform's managed settings folder, `skills` in `$CLAUDE_CONFIG_DIR` or `~/.claude`, then `.claude/skills` in the working directory and each parent up to the repository root | `<folder>/<name>/SKILL.md`; hidden folders, `synced` and `anthropic-skills` skipped |
| Codex | `skills` in each project `.codex` folder (nearest first, whatever Codex's project trust), `$CODEX_HOME/skills`, the bundled skills Codex extracts to `$CODEX_HOME/skills/.system` (only when provider-bundled skills are on in `/rosetta`, and unless `[skills.bundled] enabled = false`), `/etc/codex/skills` | Nested, up to six folders deep; hidden folders skipped; bundled skills are direct child folders, symlinks not followed |
| Grok Build | `.grok/skills` and `.agents/skills` from the working directory up to the repository root, `[skills] paths` entries inside the repository, `$GROK_HOME/skills`, `~/.agents/skills`, other `[skills] paths` entries, `$GROK_HOME/bundled/skills` and `$GROK_HOME/managed-skills` (only when provider-bundled skills are on in `/rosetta`); `[skills] ignore` and `disabled` in `$GROK_HOME/config.toml` leave skills out | Nested, up to six levels; hidden folders skipped |
| Antigravity | `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills`, `.agents/skills` in the personal folder, `skills` in the project's `.agents`, `.agent`, `_agents` and `_agent` folders (working directory outward), `~/.gemini/config/skills`, `~/.gemini/antigravity/skills`, `~/.agents/skills` | `<folder>/<name>/SKILL.md`, plus `<package>/<version>/SKILL.md`, which loads the highest stable version |

Commands come from Claude Code, Grok Build and Antigravity:

- Claude Code: `*.md` under `commands` in `$CLAUDE_CONFIG_DIR` or `~/.claude`, then under
  `.claude/commands` in the working directory and each parent up to the repository root. A file in a
  subfolder is namespaced, so `frontend/component.md` is `/frontend:component`. A skill with the
  same name takes precedence.
- Grok Build: top-level `*.md` in `.grok/commands` and `.agents/commands` from the working directory
  up to the repository root, then `$GROK_HOME/commands` and `~/.agents/commands`. The command is
  named by its frontmatter `name` normalized (lowercased, spaces and underscores become hyphens,
  other characters dropped) when that is valid, else by the file name; without a frontmatter
  `description` it is described by the body's first paragraph. A skill of that name in the sibling
  `skills` folder takes precedence, and `[skills] ignore` and `disabled` apply.
- Antigravity: Markdown workflows, the top-level `*.md` in `.agents/workflows` of the personal
  folder, then `workflows` in the project's `.agents`, `.agent`, `_agents` and `_agent` folders
  (working directory outward), then `~/.gemini/config/global_workflows`. A file needs
  frontmatter between two `---` lines; the command is named by its `name`, else by the file name,
  `disable-slash-command: true` hides it, and an Antigravity skill of that name takes precedence.
  Python workflows (`workflow.json`) are reported and do not run.

Codex `rust-v0.180.0` has no custom prompt loader, so `$CODEX_HOME/prompts` is not imported and
`/rosetta status` reports the folder.

These commands use their harness's argument syntax (and Claude Code's namespaced names), so Rosetta
renders them itself. When you submit
`/name args`, Rosetta renders the file through Pi's `input` event and Pi expands the result as a
prompt; Rosetta also adds the names to Pi's slash-command autocomplete. A name Pi already knows
(an extension command, prompt template or skill) stays Pi's.

| Harness | Placeholders |
| --- | --- |
| Claude Code | `$ARGUMENTS`; `$ARGUMENTS[N]` and `$N`, counted from 0, with arguments split like a shell; `$name` for names listed in an `arguments` frontmatter field; `${CLAUDE_SESSION_ID}`, `${CLAUDE_SKILL_DIR}` (the file's folder) and `${CLAUDE_PROJECT_DIR}` (the launch directory). Arguments no placeholder used are appended after `ARGUMENTS:`. Then each `` !`command` `` and ` ```! ` block runs with `bash` in the working directory, stderr included, and its output replaces it. A command runs when every part matches a `Bash` rule in the file's `allowed-tools` or an allow rule in Claude's settings; a deny or ask rule, a failure (exit 1 from a search or comparison command is not one) or a 2-minute timeout cancels the whole command file, and so does a command nothing allows. `disableSkillShellExecution` replaces each command with Claude Code's policy text, except in managed files. |
| Grok Build | `$ARGUMENTS`, `${ARGUMENTS}`, `$ARGUMENTS[N]` and `$N`, counted from 0, with arguments split on whitespace; `${SKILL_DIR}`, `${CLAUDE_SKILL_DIR}`, `${SESSION_ID}` and `${CLAUDE_SESSION_ID}`. Unused arguments are appended after `**ARGUMENTS:**`. |
| Antigravity | None. The workflow's body, after its frontmatter, is the prompt, and any arguments follow it after a blank line. |

## Subagents

Each harness's custom agent definitions become named agents in Pi when the
[pi-subagentura](https://www.npmjs.com/package/pi-subagentura) extension is installed. At session
start, after `/reload` and after a trust change, Rosetta registers each agent on Pi's event bus
with `pi-subagentura:runtime-agent-register:v1`, giving its description, prompt, Pi tool names,
model and thinking level. The model calls it by name, for example `subagent_isolated` with
`{ "agent": "reviewer", "task": "..." }`, and `/subagentura-agents` lists it. Because
pi-subagentura does not tell the model which named agents exist, Rosetta adds the registered agents
to Pi's system prompt, one `- name: description (tools: ...)` line each, as each harness shows its
own agents to its model. Without pi-subagentura, `/rosetta status` still lists the agents it found and
says that none were registered.

| Harness | Agent files, in order | Format |
| --- | --- | --- |
| Claude Code | `.claude/agents` in the managed settings folder, each `.claude/agents` from the working directory up to the repository root (closest first), then `~/.claude/agents` (or `$CLAUDE_CONFIG_DIR/agents`), each searched recursively for `*.md` | Markdown with YAML frontmatter: `name`, `description`, `tools`, `disallowedTools`, `model`, `effort`; the body is the prompt |
| Codex | `[agents.<name>]` tables and `agents/**/*.toml` in `/etc/codex`, `$CODEX_HOME`, then each trusted project `.codex` folder from the root down; a later folder's role replaces an earlier one | TOML: `name`, `description`, `developer_instructions`, `model`, `model_reasoning_effort` |
| Grok Build | `.grok/agents` in the working directory and each parent up to the repository root (closest first; the working directory alone outside a repository), then `$GROK_HOME/agents`, each holding `*.md` files directly | Markdown with YAML frontmatter: `name`, `description`, `tools`, `capabilityMode`, `model`, `effort`; the body is the prompt |
| Antigravity | `agents` in the personal folder's `.agents`, then in the project's `.agents`, `.agent`, `_agents` and `_agent` folders (working directory outward), then `~/.gemini/config/agents`, each holding `<name>.md` or `<name>/agent.md` | Markdown with YAML frontmatter: `name`, `description`, `tools`, `excludeDefaultComponents`, `model`, `subagent`, `disabled`; the body is the prompt |

Claude Code agents follow Claude Code's rules: `name` and `description` are required, a file
without `name` is documentation, and a name starting with `-`, containing `:` or longer than 256
characters is skipped. Read, Edit and MultiEdit, Write, Bash, PowerShell, Grep and Glob become
Pi's `read`, `edit`, `write`, `bash` and `ls`, `powershell`, `grep` and `find`; a specifier such
as `Bash(git *)` is dropped, `disallowedTools` is removed first, and `disallowedTools` alone
narrows Pi's built-in tools. The `model` aliases `opus`, `sonnet`, `haiku` and `fable` select the
newest model of that family Pi knows, unless `ANTHROPIC_DEFAULT_<FAMILY>_MODEL` pins another id;
while the session runs a model of the family, the alias runs on that model, following model
switches. `inherit` keeps the parent's model, and `CLAUDE_CODE_SUBAGENT_MODEL` and
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE` apply as in Claude Code. `effort` becomes the thinking level of
the same name, overridden by `CLAUDE_CODE_EFFORT_LEVEL` and filled in by
`CLAUDE_CODE_SUBAGENT_EFFORT`; these variables are read from the `env` blocks of managed and user
settings, then the environment. An `Agent(<name>)` rule, or a bare `Agent`, in `permissions.deny`
keeps agents from registering.

Codex roles follow Codex's own rules: a standalone file needs `name`, `description` and
`developer_instructions`; a file a `[agents.<name>]` table names may omit the name and instructions;
within a folder the first role of a name wins, and a later folder's role keeps the description and
file it lacks from an earlier one. `developer_instructions` becomes the prompt, `model` the model,
and `model_reasoning_effort` the thinking level (`none` is `off`), each falling back to
`agents.default_subagent_model` and `agents.default_subagent_reasoning_effort`.
`features.shell_tool = false` leaves only `edit` and `write`. Sandbox, approval, provider and MCP
settings in a role file are ignored, as in Codex. `agents.enabled = false` loads no Codex agent
unless `features.multi_agent_v2` is on, and Codex's built-in `default`, `explorer` and `worker`
roles are not registered.

Grok Build agents follow Grok's rules: frontmatter with `name` and `description` is required (a
number is read as written, so `1.50` stays `1.50`), and an `effort`, `permissionMode`, `isolation`,
`memory`, `promptMode` or `capabilityMode` outside its values skips the file. An agent registers
under its frontmatter `name`, whatever its file is called. The first file of a name wins, and a user
agent named after one of Grok's built-in `general-purpose`, `explore` and `plan` is skipped, while a
project agent of that name loads. Agents in `$GROK_HOME/bundled/agents` are not registered, because
Grok counts them as built-in and does not offer them to its model. `tools` takes Grok names
(`run_terminal_command`, `read_file`, `write`, `search_replace`, `grep`, `list_dir`, `glob`) and
Claude Code names, which become Pi's `bash`, `read`, `write`, `edit`, `grep`, and `find` and `ls`; a
name no Pi tool stands for grants nothing and the rest of the list still applies. `disallowedTools`
removes nothing, because Grok's daemon route does not read it. `capabilityMode` keeps Pi's reading
tools (`read-only`) and adds `edit` and `write` (`read-write`) or `bash` (`execute`). A
`[subagents.models]` pin in `$GROK_HOME/config.toml` is the agent's model, and an agent with a pin
Pi does not know runs on its parent's model; without a pin `model` is the model. `effort` becomes
the thinking level of the same name. `GROK_SUBAGENTS` or `[subagents] enabled = false` turns Grok
agents off, and `[subagents.toggle]` turns off one. Grok's `.claude/agents` folders are left to the
Claude Code adapter.

Antigravity agents follow Antigravity's rules: `name` and `description` are required, the first
folder's agent of a name wins, and `disabled: true` or `subagent: false` leaves an agent out. An
unknown `model` tier or `commandExecutionPolicy` skips the file. `tools` counts only with
`excludeDefaultComponents: true`, and then `run_command`, `read_file`, `write_file`, `edit_file`,
`grep_search`, `find_by_name` and `list_dir` become Pi's `bash`, `read`, `write`, `edit`, `grep`,
`find` and `ls`, and no other tool is given; otherwise the agent keeps Pi's usual tools. The tiers
`flash`, `pro` and `flash_lite` select the newest Gemini model of the tier Pi knows
(`gemini-<version>-flash`, `gemini-<version>-pro` or its preview, `gemini-<version>-flash-lite`),
and `inherit` keeps the parent's model.

Tool names are translated to Pi's, and a tool or setting a Pi subagent cannot apply is listed as
unsupported in `/rosetta status`. A model is resolved against Pi's model registry, whatever a
provider calls it: `claude-sonnet-5-6`, `anthropic/claude-sonnet-5.6` and `claude-sonnet-5.6` are
the same model. Providers Pi has credentials for come first, preferring the session's own provider
and then the harness's (`anthropic`, `openai` and `openai-codex`, `xai`, `google` and
`google-vertex`), so a Claude agent runs on OpenRouter or Bedrock when that is where you are signed
in; without credentials, the harness's own provider is used. When no provider has the model, the
agent is registered without one and `/rosetta status` reports the dropped model. Project agents load
only when the project is trusted; otherwise they are listed as withheld. When two agents share a
name, the one from the highest scope (managed, then project, then user) wins, and within a scope the
earlier harness in registry order; the others are listed as duplicates. An agent whose name is also
a pi-subagentura profile file (`agents/<name>.md` in Pi's agent directory, or `.pi/agents/<name>.md`
in a project Pi trusts when `PI_SUBAGENTURA_PROJECT_AGENTS=1`) is not registered, so that profile
stays usable, and `/rosetta status` reports the clash. An agent pi-subagentura refuses is reported
with its error. A description becomes one line, cut at 1024 characters, because pi-subagentura
accepts no longer or multi-line description.

## Deduplication

Rosetta removes copies before they reach the model, comparing text after removing a byte-order mark,
normalizing line endings, trimming trailing spaces, and collapsing runs of blank lines.

- Rules: Pi itself loads the first of `AGENTS.override.md`, `AGENTS.md` and `CLAUDE.md` in its
  agent directory and in the working directory and every ancestor. A rule is dropped when it is one
  of the context files Pi loaded, when its text matches one of them (whole or without
  frontmatter), or when its file or text matches a rule kept earlier.
- Skills and commands: Rosetta starts from the skill and prompt files Pi loaded, then admits each
  harness file in registry order unless it is the same file by real path or has the same text as a
  file already admitted. Before each prompt it also drops any Rosetta skill whose text duplicates a
  skill in Pi's final skill list. Two different skills that share a name are left to Pi, which keeps
  the first.
- Hooks: the same command bound to the same Pi moment by two harnesses runs once, as the hook of the
  earlier harness, when both copies run the same way: both wait for the result or both run in the
  background, and both or neither block when the hook fails. Within a harness, identical Claude
  Code handlers (same command, arguments and shell) from several settings files run once, and Grok
  merges copies that run the same thing with the same arguments and environment, as Grok does.
  Codex and Antigravity run every copy, as they do upstream.

`/rosetta status` lists every dropped copy and what it duplicates.

## Hooks

Rosetta runs each harness's command hooks at the matching Pi events, with the payload, tool names,
matchers, output rules, environment, timeouts and combination rules of the targeted release.

### Hook sources and switches

| Harness | Files | Switches honored |
| --- | --- | --- |
| Claude Code | `managed-settings.json` and `managed-settings.d/*.json` in the platform's managed folder; `settings.json` in `$CLAUDE_CONFIG_DIR` or `~/.claude`; `.claude/settings.json` in the working directory; `.claude/settings.local.json` at the repository root (and in the working directory) | `disableAllHooks` after settings precedence (from managed settings it disables every hook, elsewhere managed hooks still run); `allowManagedHooksOnly` in managed settings |
| Codex | `[hooks]` in `/etc/codex/requirements.toml`; `hooks.json` and the `[hooks]` table of `config.toml` in `/etc/codex`, `$CODEX_HOME`, and each project `.codex` folder from the project root down to the working directory (a linked worktree uses its main checkout's project hooks) | `features.hooks` (or its alias `features.codex_hooks`); `[hooks.state."<key>"] enabled = false`; `trusted_hash`; `allow_managed_hooks_only`; project folders count only when Codex's `[projects."<path>"] trust_level` is `trusted` |
| Grok Build | `[hooks]` in `/etc/grok/requirements.toml`, `$GROK_HOME/requirements.toml`, `$GROK_HOME/config.toml`, `$GROK_HOME/managed_config.toml` and `/etc/grok/managed_config.toml`; `$GROK_HOME/hooks/*.json`; files and folders listed in `$GROK_HOME/hooks-paths`; `~/.claude/settings.json` and `settings.local.json`; `.grok/hooks/*.json`, then `.claude/settings.json` and `.claude/settings.local.json`, in each directory from the workspace root down to the working directory | `$GROK_HOME/disabled-hooks`; `[compat.claude] hooks = false` in `$GROK_HOME/config.toml`; `allow_managed_hooks_only` in a policy layer or Claude Code's managed settings; no project hooks when Pi starts in `$HOME`, a filesystem root or a temporary directory, or in a repository git cannot open (`safe.directory`) |
| Antigravity | `~/.gemini/config/hooks.json`; `hooks.json` in `.agents`, `.agent`, `_agents` and `_agent` in each directory from the repository root down to the working directory | `enabled: false` on a named hook |

Codex runs a user or project hook only after you have reviewed that exact definition in Codex,
which records its hash as `trusted_hash` under `[hooks.state]` in `$CODEX_HOME/config.toml`. Rosetta
computes the same hash and runs such a hook only when it matches, so a hook that changed since you
reviewed it stays off until you review it again in Codex. Managed hooks (`/etc/codex` and
`requirements.toml`) need no hash.

Claude Code settings are rediscovered before an event when one of their files changed since the
hooks loaded. A `CLAUDE_CONFIG_DIR` set in the `env` of managed settings applies before the
environment variable.

An Antigravity `hooks.json` is read as plain JSON: a file with comments or trailing commas is
reported by `/rosetta status` and its hooks do not run.

Only command hooks run. Claude `http`, `mcp_tool`, `prompt` and `agent` handlers, Codex `mcp_tool`,
`prompt` and `agent` handlers, Grok `http` and `prompt` handlers, Antigravity `prompt` handlers, and
hooks for events with no Pi counterpart are listed by `/rosetta status` and not run. A handler
Rosetta does not run but that would block when it fails counts as failed every time it is selected,
so it blocks every tool call or prompt it selects. That covers a Claude Code `http` or `mcp_tool`
handler with `onFailure: "block"`, a trusted Codex `mcp_tool` handler with `onFailure: "block"`, and
a Grok `http` or `prompt` handler with `failClosed` on `PreToolUse` or `UserPromptSubmit`.

### Events

| Pi moment | Claude Code | Codex | Grok Build | Antigravity |
| --- | --- | --- | --- | --- |
| Session start | `SessionStart` | `SessionStart` | `SessionStart` (observed only) | `SessionStart` |
| User prompt (`input`) | `UserPromptSubmit` | `UserPromptSubmit` | `UserPromptSubmit` | |
| Turn start and end | | `PreModelRequest` at turn start, `PostModelRequest` when the turn's reply ends, before its tools (observed only) | | `PreInvocation`, `PostInvocation` |
| Tool call | `PreToolUse` | `PreToolUse` | `PreToolUse` | `PreToolUse` |
| Tool result | `PostToolUse` on success, `PostToolUseFailure` on error (not after a user abort) | `PostToolUse` on success and for failed `bash` calls | `PostToolUse`; `PostToolUseFailure` for failed MCP and non-built-in tools | `PostToolUse` |
| Run ends (`agent_before_settle`) | `Stop` when completed, `StopFailure` when a model request failed or hit the output limit | `Stop` when completed | `Stop` when completed, `StopFailure` on an error | `Stop` (only a completed run can continue) |
| Run interrupted | `Interrupt` (user abort, hook halt; not when the session is switched, forked or shut down) | `Interrupt` (user abort) | `StopCancelled` (user abort, blocked prompt, hook halt) | `Stop` observed (user abort, hook halt) |
| Before compaction | `PreCompact` | `PreCompact` | `PreCompact` (observed only) | |
| After compaction | `PostCompact`, and `SessionStart` with source `compact` | `PostCompact`, and `SessionStart` with source `compact` | `PostCompact` | |
| Session end | `SessionEnd` | `SessionEnd` | `SessionEnd`, and an observed `Stop` | |

What a hook can do depends on the event, as in its harness:

- Session start: context goes into a `rosetta-hooks` system-prompt section (Claude and Codex
  `SessionStart` after compaction replaces it).
- User prompt: block the prompt (Pi drops it and shows the reason), ask for confirmation, or add
  context that reaches the model with the prompt.
- Tool call: deny, ask for confirmation (denied when Pi has no UI), rewrite the input, add context
  to the result, or stop the agent. A call a Codex hook denies reads to the model as Codex's block
  text (`Command blocked by PreToolUse hook: <reason>` for `Bash` and `apply_patch`). A rewrite is
  mapped back to Pi's arguments and checked against the Pi tool's schema; one that cannot be
  expressed in Pi, or fails the schema, blocks the call.
  An Antigravity `overwrite` that changes arguments starts the tool result with Antigravity's notice
  naming the changed keys.
- Tool result: replace the output, append feedback or context, or stop the agent after the tool.
  Appended text is labelled `[<harness> <event> hook]`, except Claude Code's, which reads as in
  Claude Code: `PostToolUse:<tool> hook blocking error from command: "<command>": <reason>` and
  `<event>:<tool> hook additional context: <text>`. A Claude Code refusal is the tool result
  `PreToolUse:<tool> hook error: <reason>`, and a Claude Code `updatedToolOutput` for a built-in
  tool applies only as an object. Codex tool-hook context arrives as its own message after the
  result, holding only the text.
- Run ends: keep the agent working with the hook's feedback (Claude Code words a block
  `Stop hook feedback:` and the reason on the next line, and `additionalContext` as a
  `Stop hook additional context:` system reminder). Consecutive continuations are capped
  at 8 for Claude Code (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` changes it; the count resets when a tool
  runs), 8 for Grok, 10 for Antigravity, and at Rosetta's own limit of 8 for Codex, which sets no
  cap. Every count also resets with each prompt. Codex feedback reaches the model as Codex's
  `<hook_prompt hook_run_id="stop:<n>:<hook file>">` message, where `<n>` is the hook's place in
  Codex's hook list.
- Before compaction: cancel a manual or threshold compaction. Overflow-recovery compaction always
  runs.
- After compaction: Codex `PostCompact` `continue: false` stops the agent, so a turn that
  overflowed is not retried; after a manual `/compact` it shows a warning.
- Codex hook text that reaches the model (context, `Stop` feedback, a replaced tool output) above
  its token limit (about 2,500 tokens, or the hook's `additionalContextLimit`) is saved under
  `<temp>/hook_outputs/<session id>/` and replaced by a preview ending in the file's path.
- Antigravity `PreInvocation` and `PostInvocation`: context reaches the model before its next
  request, and `terminationBehavior: "terminate"` stops the agent. `PostInvocation`
  `"force_continue"` on the run's last reply keeps the agent working; these continuations count
  toward Antigravity's limit of 10. An Antigravity `Stop` hook continues the run only with
  `decision: "continue"`; any other decision lets it end.
- Observed events only show the hook's messages.

### Tool names

Each hook sees tool calls in its harness's vocabulary:

| Pi tool | Claude Code | Codex | Grok Build | Antigravity |
| --- | --- | --- | --- | --- |
| `bash` | `Bash` | `Bash` | `run_terminal_command` | `run_command` (`CommandLine`) |
| `read` | `Read` (`file_path`, `offset`, `limit`) | `Bash` with the equivalent `cat` or `sed -n` command | `read_file` (`target_file`) | `read_file` (`Path`, `StartLine`, `EndLine`) |
| `write` | `Write` (`file_path`, `content`) | `apply_patch` with an Add File patch | `write` (`file_path`, `content`) | `write_file` (`Path`, `Content`, `Overwrite`) |
| `edit` | `Edit`, once per edit (`file_path`, `old_string`, `new_string`) | `apply_patch` with an Update File patch | `search_replace`, once per edit | `edit_file`, once per edit (`Path`, `Target`, `Replacement`) |
| `grep` | `Grep` | `Bash` with the equivalent `rg -n` command | `grep` | `grep` (Pi's arguments) |
| `find` | `Glob` | `Bash` with the equivalent `rg --files` command | `list_dir` (`target_directory`) | `find` (Pi's arguments) |
| `ls` | `Bash` with an `ls` command | `Bash` with the equivalent `ls -A` command | `list_dir` (`target_directory`) | `ls` (Pi's arguments) |
| MCP tool | `mcp__<server>__<tool>` | `mcp__<server>__<tool>` | `<server>__<tool>` | `mcp_<server>_<tool>` |

Other tools keep Pi's name and input. A rewrite of a `read`, `grep`, `find` or `ls` call shown as
`Bash` is refused, because the Pi tool cannot run a shell command.

### Matchers

- Claude Code: `""` and `"*"` match everything. A matcher made only of letters, digits, `_`, `-`,
  spaces, `,` and `|` is a list of exact names; anything else is an unanchored regular expression.
  On non-tool events the matcher is tested against the session source, end reason, compaction
  trigger or error type. `StopFailure` allows only letters, digits, `_` and `|` in a name list.
  `if` conditions (`Tool(pattern)`) are evaluated on `PreToolUse`, `PostToolUse` and
  `PostToolUseFailure`; a hook with `if` on any other event never runs.
- Codex: a matcher made only of letters, digits, `_` and `|` is a list of exact names (no commas or
  trimming); anything else is an unanchored regular expression. `apply_patch` also matches `Write`
  and `Edit`. Matchers are ignored on `UserPromptSubmit`, `Stop`, `Interrupt` and the model
  request events, and an invalid expression disables its group.
- Grok Build: the Claude Code name-list grammar, tested against the Grok name and the Claude Code and
  client names Grok aliases (`Bash` matches `run_terminal_command`, `Edit` matches
  `search_replace`, and `Glob` and `LS` match `list_dir`). A matcher containing `mcp__` also sees
  `mcp__<server>__<tool>`. Matchers on `UserPromptSubmit` and `Stop` are ignored.
- Antigravity: only tool events take matchers. `""` and `"*"` match everything; anything else is a
  Go regular expression (RE2 syntax, Go 1.28) anchored to the whole tool name, translated to a
  JavaScript expression with the same matches, inline flags and case folding included. An
  expression Go rejects, such as a lookaround, a backreference or a repetition count above 1000,
  matches nothing, as in Antigravity. A `\p` script missing from Node's Unicode tables, or an
  expression over 1000 characters, is reported; its `PreToolUse` hook runs for every tool call, and
  its `PostToolUse` hook does not run.

### Output and exit codes

| Harness | Blocking exit | JSON on stdout | Plain stdout | Other failures |
| --- | --- | --- | --- | --- |
| Claude Code | 2, with `[<command>]: <stderr>` as the reason | Fields such as `decision`, `hookSpecificOutput`, `continue` and `systemMessage`, honored with any exit code | Context for `SessionStart` and `UserPromptSubmit` (`SessionStart:<source> hook success: <stdout>`, `UserPromptSubmit hook success: <stdout>`); ignored elsewhere | Do not block, unless `onFailure: "block"` |
| Codex | 2 with non-empty stderr, on `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`; exit 2 with empty stderr is a failure | Must match the event's output schema exactly; unknown keys and unsupported values are failures | Context for `SessionStart` and `UserPromptSubmit`, a failure for `Stop` and `Interrupt` | Do not block, unless `onFailure: "block"` |
| Grok Build | 2 | Fields such as `decision`, `permissionDecision`, `continue`, `additionalContext` and `updatedInput` | Ignored | Do not block, unless `failClosed` on `UserPromptSubmit` or `PreToolUse` |
| Antigravity | none | Fields such as `decision`, `overwrite`, `overwriteResult`, `injectSteps` and `terminationBehavior` | A failure | Never block |

Every hook's first failure in a session is shown once, and `/rosetta status` lists it.

A Claude Code hook's context, `systemMessage` or plain output over 10,000 characters is saved to a
file in a private per-session folder, and the model gets the path and the first 2,000 characters.
A handler's `statusMessage` is Pi's working message while the hook runs. On Windows without Git
Bash, a failing shell-form `PreToolUse` hook with no `onFailure` blocks the call. An `async`
`SessionStart` hook's text is not sent again while it is unchanged, until compaction or `/clear`.

### Combining hooks

Within one harness, Claude Code and Codex run matching hooks in parallel; any block wins with the
first reason in configuration order, and a rewrite comes from the last hook in configuration order
(Claude Code) or the last to finish (Codex). Grok runs hooks one after another; on `PreToolUse` and
`UserPromptSubmit` the first denial stops the chain and drops all context, and the rewrite of the
highest-authority source wins; when it changes a tool call, higher `/etc/grok` hooks check the
rewritten call again. Antigravity runs hooks one after another, ordered by hook name
across all files; each `PreToolUse` hook sees the arguments as rewritten by earlier ones, and each
`PostToolUse` hook sees the output replaced by earlier ones. Claude Code and Codex `async` hooks run
in the background (Codex at most eight at once) and their context reaches the model before its next
request.

Across harnesses, gating events (user prompt, tool call, compaction) run one harness at a time in
registry order. A later harness sees the input as rewritten by earlier ones, and a block stops the
later harnesses. Other events run every harness's hooks at once.

### Process, environment and timeouts

| Harness | Working directory | How the command runs | Environment |
| --- | --- | --- | --- |
| Claude Code | Pi's working directory | `sh -c`; a handler with `args` runs its program directly; `shell: "powershell"` uses `pwsh` | Adds `CLAUDE_PROJECT_DIR` (the real path of the directory Pi started in), `CLAUDE_EFFORT` for `PreToolUse`, `PostToolUse`, `PostToolUseFailure` and `Stop` when the effort level is known and, for `SessionStart`, `CLAUDE_ENV_FILE`; removes `CLAUDE_CODE_OAUTH_TOKEN` and the OpenTelemetry exporter variables |
| Codex | Pi's working directory | `$SHELL -lc`, else `/bin/sh -lc` | Pi's environment minus Codex's non-inheritable tokens; nothing added |
| Grok Build | The workspace root (repository root, else the launch directory) | A command that is a single path runs directly, found beside the hook file, then on `PATH`; a handler with `args` runs directly; anything else runs with `sh -c`. On Windows a bare name also tries `PATHEXT`, a `.ps1` runs with `-File` under PowerShell, and a `.cmd` or `.bat` through `cmd`. `$NAME` references are filled in when the hook loads. | Adds `GROK_HOOK_EVENT`, `GROK_HOOK_NAME`, `GROK_SESSION_ID`, `GROK_WORKSPACE_ROOT`, `CLAUDE_PROJECT_DIR` (the real workspace root) and the handler's `env`; removes `XAI_API_KEY`, `GROK_AUTH_PATH` and `OTEL_EXPORTER_OTLP_HEADERS` |
| Antigravity | The folder that holds the `hooks.json` | `sh -c`, with a leading `~` expanded | Adds `ANTIGRAVITY_CONVERSATION_ID` (the Pi session id) |

| Harness | Default timeout | Exceptions |
| --- | --- | --- |
| Claude Code | 600 s | `UserPromptSubmit` and `Interrupt` 30 s; `SessionEnd` hooks share 1.5 s, raised by their own timeouts up to 60 s or set by `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS`; `async` hooks have none |
| Codex | 600 s, at least 1 s | `SessionEnd` and `Interrupt` 1 s, clamped to 1 to 3 s |
| Grok Build | 5 s | `UserPromptSubmit` 30 s; `PostToolUse`, `PostToolUseFailure` and `Stop` 600 s; `SessionEnd` 1.5 s, or its own timeout or `GROK_SESSION_END_HOOKS_TIMEOUT_MS` up to 60 s, with the `SessionEnd` hooks running one after another within 60 s in all; a timeout of 0 keeps the default |
| Antigravity | 30 s | Zero or negative values mean 30 s |

A hook that times out, or is still running when Pi aborts the run, is killed with its process
group. Background hooks still running when the session ends are killed too.

## Goals

A goal belongs to one Pi session and is stored at `<agent dir>/rosetta/goals/<session id>.json`.

| Command | Effect |
| --- | --- |
| `/goal` | Shows the goal, its status and elapsed time |
| `/goal set <objective>` | Sets or replaces the goal, starts its timer, and starts work |
| `/goal set` | Asks the model to choose the goal |
| `/goal pause`, `/goal resume`, `/goal cancel` | Change the status; `resume` also starts work |
| `/goal import` | Imports a goal for this repository from another harness |
| `/goal import <session id>` | Imports a paused goal from another Pi session |

The model's `goal` tool supports `get`, `set`, `pause`, `resume` and `complete`. While a goal is
active its objective is in the system prompt, and Pi continues automatically when a run ends. The
goal pauses after three consecutive continuations without a successful tool call, after 25
continuations, when a run is interrupted or ends in an error, and whenever the agent stops without
continuing. A user message, `/goal set`, `/goal resume` and an import reset both counts. A goal that
was active when its session closed is paused when the session reopens. Without a UI (print and JSON
modes), a `/goal` command that starts work waits for it, so `pi -p "/goal set <objective>"` runs the
goal loop in one invocation.

Elapsed time accrues while the goal is active and the session is open; a heartbeat every minute
bounds the time lost to a crash. The state is published on the `rosetta:goal` event channel as
`{ status, usedSeconds, activeSince }` (or `null` when there is no goal or the session shuts down)
and as the `rosetta-goal` status text, such as `goal active 4m 12s`. An event on
`rosetta:goal:request` republishes it.

### Goal import

`/goal import` looks for goals whose working directory is in the session's repository (or, outside
a repository, the working directory itself), offers a choice when there are several, newest first,
and asks for confirmation with any caveats. The imported goal keeps its elapsed time and arrives
paused, unless its harness reports it complete or cancelled; `/goal resume` starts work on it. The
goal records where its source conversation is stored, and the `goal` tool reports that path.

| Harness | Source |
| --- | --- |
| Claude Code | The last `/goal <condition>` in each of the 60 most recently modified transcripts under `projects` in `$CLAUDE_CONFIG_DIR` or `~/.claude` for the repository and its subdirectories. A later `/goal clear` (or `stop`, `off`, `reset`, `none`, `cancel`), `/clear`, or a "Goal failed" or "Goal ended by its own stop rule" record marks it cancelled, and "Goal achieved" marks it complete. Elapsed time is estimated from timestamps. |
| Codex | `thread_goals` in `goals_1.sqlite`, joined to the thread's directory and rollout in `state_5.sqlite`, in Codex's SQLite home (`sqlite_home`, else `CODEX_SQLITE_HOME`, else `CODEX_HOME`). A `complete` goal imports as complete, and `budget_limited`, also terminal in Codex, as cancelled. |
| Grok Build | `goal/state.json` in each session under `$GROK_HOME/sessions` whose `summary.json` records a working directory in scope |
| Antigravity | A conversation folder in `~/.gemini/<app>/brain` (`antigravity`, `antigravity-cli` or `antigravity-ide`) whose `implementation_plan.md`, `task.md` or metadata mention a path in the repository. The first heading is the objective, `task.md` checkboxes give progress, and a list with every box checked marks it complete. Elapsed time is estimated. |

### Goal transfer between Pi sessions

`/goal import <session id>` continues a goal in a fresh Pi session without its conversation:

1. In the session that has the goal, run `/goal pause`.
2. Run `/session` and note its `ID`.
3. Run `/new` to start a fresh session.
4. Run `/goal import <ID>` and confirm.
5. Run `/goal resume`.

The new goal has the same objective and elapsed time, arrives paused, and records the source
session id and goal id; the `goal` tool names the source session. The source session's goal record
and conversation are left untouched, so its goal stays paused there and must not also be resumed,
or both sessions would work on it and count its time. The import is refused when the id is the
current session's, when that session has no goal record or a malformed one, when its goal is not
paused or was set outside this repository (or, outside a repository, this working directory), and
when the current session already has a goal.

## The `/rosetta status` panel

`/rosetta status` shows the trust decision and how to change it; each harness with its target and home
folder; the rules loaded with their triggers, and the rules skipped with the reason; the skill
folders with their skill counts and the ones withheld for trust; the commands; the duplicates left
out; the hooks that run, the ones that run once as another harness's copy, and the ones withheld
for trust; hooks not run or not run as written, with the reason; the agents (each with its
harness, scope, path, status, model or dropped model, and the settings not applied), the ones
withheld for trust or left out as duplicates, and whether pi-subagentura is loaded; and any
discovery problems. It suggests `/reload` when skills or commands changed on disk. The arrow and
page keys scroll the panel, and Escape or Enter closes it.

## Other commands

- `/rosetta trust` and `/rosetta untrust` save the project trust decision.
- `/rule-<name>` inserts a manual Antigravity rule.
- `/exit` exits Pi. `/clear` and `/reset` start a fresh session.
- `/rename <name>` names the session; with no name it shows the current one.
- `/branch` copies the conversation up to its latest entry into a new session, as Pi's `/clone`
  does.
- `/effort <level>` sets the thinking level (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`,
  `max`; `none` means `off`) and reports the level the model accepted. With no level, or
  `status`, it shows the current one.

## Where Rosetta differs from each harness

Rosetta records its disposition for every upstream claim. The behavior below is what a user would
notice; `evidence/conformance/<harness>.json` (`claude`, `codex`, `grok`, `antigravity`, and
`engine` for Pi) lists every divergence and unsupported feature with its reason.

All harnesses:

- A hook rewrite that Pi cannot express blocks the tool call, and the original input does not run.
- Overflow-recovery compaction is never cancelled.
- Harnesses without a `Stop` continuation cap get Rosetta's cap of 8.
- Project skills and commands wait for Rosetta's trust decision even where the harness loads them
  without one.
- Harness MCP servers are not imported into Pi.

Claude Code: plugin skills, commands, hooks and MCP servers are not imported, and `claudeMd` from
MDM, registry or server-managed settings is not read. An answer to the external import dialog is
not written to Claude Code's config, so a new Pi process asks again. A subdirectory's
`.claude/CLAUDE.md` does not load on demand, and a `.claude/rules` folder is read in path order
where Claude Code uses directory-listing order. `permissionDecision: "defer"` stops the agent before
the call runs, where a `claude -p` run ends with the call deferred for its host to resume.
`PostToolUse` block reasons and context ride in the tool result, and `SessionStart` context in the
system prompt, where Claude Code sends system messages. Pi names a skill by its frontmatter `name`,
where Claude Code names it by its folder, and skips a `SKILL.md` without a description.
`mcp_server.source` is always `dynamic`.
`PreCompact` plain output is dropped, because Pi cannot add instructions to a compaction.
`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP=0` keeps Rosetta's cap of 8; in Claude Code it removes the cap.
What a `SessionStart` hook writes to `CLAUDE_ENV_FILE` is not applied to later commands. `asyncRewake`
deliberately runs as a plain `async` hook. Saved hook output goes to a temporary folder removed when
Pi exits. `tool_response` objects have no `gitDiff`; Bash `stderr` is empty because Pi merges it
into the output; Grep content has no
`--` separators between context groups; and when one Pi `edit` call makes several edits, each Edit
carries the original file of the whole call. Only `allowed-tools` and settings `Bash` rules decide
whether an injected `` !`command` `` runs. Payloads carry
`effort` only when Pi reports the provider's level or the model is an Anthropic one Pi maps, and
`CLAUDE_EFFORT` reaches hooks but not Pi's `bash` tool. `PostToolUseFailure` treats any abort
Rosetta did not cause as the user's. `StopFailure` error types are matched by name, so an HTTP
status Claude Code maps by number, such as 403 or 404, gives `unknown`. A run that fails outside a
model request fires neither `Stop` nor `StopFailure`, and quitting Pi while an earlier shutdown
handler is slow can fire `Interrupt`. `CLAUDE_CONFIG_DIR` is read from managed settings files and
the environment only. Without a UI, project hooks still need Rosetta's trust decision, where Claude
Code treats the folder as trusted. Plugin subagents are not imported. Agent settings a Pi subagent
cannot hold (permission mode, turn limit, hooks, MCP servers, preloaded skills, memory, worktree
isolation, background, color) are not applied; a `tools` list naming only tools Pi lacks gives the
agent no tools, and `disallowedTools` alone also withholds MCP and extension tools. A model alias
always selects the listed version, even when the parent runs another version of that family;
project settings `env` blocks do not choose agent models or effort; and a changed agent file takes
effect after `/reload`.

Codex: project `AGENTS.md` files are left to Pi, so Codex's project-root bound, fallback file names,
size limit and its skip for a project marked `untrusted` do not apply to them. `~/.agents/skills`
and `.agents/skills` are left to Pi, plugin skills and plugin hooks are not imported, and a skill
whose `agents/openai.yaml` sets `allow_implicit_invocation: false` is still listed in the model's
prompt. MDM and cloud-managed requirements are not read.
`read`, `grep`, `find` and `ls` reach hooks as `Bash` commands that cannot be rewritten, and a
rewritten patch maps back only when it adds one file (for `write`) or updates one file (for `edit`).
Payload values Pi cannot supply are filled in: `turn_id` is Pi's prompt or turn id,
`permission_mode` is always `bypassPermissions`, an `apply_patch` result's wall time is Pi's tool
time, and model-request hooks fire once per Pi turn with `kind` `sampling`; a failed one never
carries the usage Codex reports for an incomplete response.
`PreCompact` cancels compaction only with `continue: false`.
`workspace_roots` lists only Pi's working directory.
Codex's built-in agent roles are not registered. A role's reasoning summary, verbosity,
personality, service tier, turned-off skills and nicknames are listed as unsupported, and
`ultra`, `persistent` and model-defined efforts as well. A role without
`developer_instructions` is reported and not registered, because pi-subagentura needs a
prompt. A role whose tools are limited by `features.shell_tool = false` gets no MCP tools.

Grok Build: instruction files, rules, skills, commands and MCP servers that Grok reads through its
Claude Code and Cursor compatibility are not read by the Grok adapter, nor are Cursor hooks. A
`[skills] disabled` skill is left out of the skill list, and a command does not hide a same-named
skill at another level. Project instruction files load in a folder that is not trusted. Claude
Code settings hooks are read by both adapters and run once, through the adapter registered first.
`team_hooks.json`, plugin and agent hooks, skills synced from a managed workspace and the MDM pin
are not read; a signed `~/.grok/requirements.toml` is treated as
unsigned, and `disabled-hooks` names apply in every project. The `safe.directory` check does not
follow `[include]` files or `GIT_DIR`. Pi `find` and `ls` both appear as `list_dir`; its
`toolResult.files` are what Pi's tool listed (`ls` lists one level); Grok lists recursively.
Pi's `bash` has no `description`, so `run_terminal_command` shows an empty one unless a hook's
rewrite set it. Hooks never see Grok's `Execute` tool or its `toolUseId` form. A cut tool-input
string carries Rosetta's own tag. `StopCancelled` reports only `user_interrupt`, `hook_blocked` and
`hook_stopped`. Rosetta's trust decision stands in for Grok's trusted folders, and project hooks stay
gated by it even when Grok's folder trust is off. On Windows an inline hook command still runs
under `sh -c`. Plugin agents, subagent roles and
personas are not read, so a role or persona never changes an agent's model, effort or tools. A
`promptMode: full` prompt is appended to Pi's system prompt, which stays, and agent
settings a Pi subagent cannot hold (permission mode, preloaded skills, turn limit, worktree
isolation, background, color, initial prompt, MCP servers, hooks, memory, completion requirement)
are not applied. Project agents wait for Rosetta's trust decision, though Grok loads them in an
untrusted folder.

Antigravity: plugin rules, skills, workflows, agents and hooks, `rules.json`, `skills.json`,
`agents.json`, `plugins.json` and `workflows.json` manifests, JSON agents (`agent.json`), Python
workflows, and `hooks.json` and `mcp_config.json` in the personal folder are not read. Typing a
workflow's `/name` sends its body as the prompt, while agy lists workflows in its system prompt
and lets the model open the file; the 12,000-character limit is not enforced, and project
workflows wait for Rosetta's trust decision, which Antigravity does not require. An agent's
listed tools are not added to Pi's usual tools unless `excludeDefaultComponents` is set, a model
tier names Pi's latest model of that tier, and the execution policy, MCP servers, skills, rules,
hooks and Antigravity's default prompt sections are not applied. When a
global context file resolves to a project file that Antigravity would load as well, such as a
project rule that is not `always_on`, Rosetta loads the text once, as the global file. Matcher
`\p` classes and case folding use Node's Unicode tables, which can be older than Go 1.28's Unicode
17.0.0. The `Stop` continuation cap is fixed at 10: Antigravity reads it from internal
configuration that no user setting is known to reach. `conversationId` is the Pi session id,
`transcriptPath` is Pi's session file, `artifactDirectoryPath` is a private per-session folder
created in the system temporary directory and removed when Pi exits, and step and invocation
numbers are Pi's turn index. `SessionStart` injected steps reach
the model through the system prompt; `toolCall` and `checkpoint` steps are ignored, and injected
media are dropped. Goal import infers goals from plan and task files and does not read
Antigravity's conversation store.
