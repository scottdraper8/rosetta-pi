<!-- markdownlint-disable-next-line MD041 -->
<div align="center">

# Rosetta Pi

[![Pi](https://img.shields.io/badge/Pi-1.11.0+-ff79c6?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1NjAgNTYwIj48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTQyMCAyODBIMjgwVjE0MEgxNDBWMjgwSDI4MFY0MjBIMTQwVjU2MEgwVjBINDIwVjI4MFoiLz48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTU2MCA1NjBINDIwVjI4MEg1NjBWNTYwWiIvPjwvc3ZnPg==&labelColor=6272a4)](https://pi.dev)
[![Claude Code](https://img.shields.io/badge/Claude_Code-2.1.358-ffb86c?logo=claude&logoColor=white&labelColor=6272a4)](https://docs.claude.com/en/docs/claude-code)
[![Codex](https://img.shields.io/badge/Codex-0.180.0-f1fa8c?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHBhdGggZmlsbD0id2hpdGUiIGQ9Ik0yMi4yODE5IDkuODIxMWE1Ljk4NDcgNS45ODQ3IDAgMCAwLS41MTU3LTQuOTEwOCA2LjA0NjIgNi4wNDYyIDAgMCAwLTYuNTA5OC0yLjlBNi4wNjUxIDYuMDY1MSAwIDAgMCA0Ljk4MDcgNC4xODE4YTUuOTg0NyA1Ljk4NDcgMCAwIDAtMy45OTc3IDIuOSA2LjA0NjIgNi4wNDYyIDAgMCAwIC43NDI3IDcuMDk2NiA1Ljk4IDUuOTggMCAwIDAgLjUxMSA0LjkxMDcgNi4wNTEgNi4wNTEgMCAwIDAgNi41MTQ2IDIuOTAwMUE1Ljk4NDcgNS45ODQ3IDAgMCAwIDEzLjI1OTkgMjRhNi4wNTU3IDYuMDU1NyAwIDAgMCA1Ljc3MTgtNC4yMDU4IDUuOTg5NCA1Ljk4OTQgMCAwIDAgMy45OTc3LTIuOTAwMSA2LjA1NTcgNi4wNTU3IDAgMCAwLS43NDc1LTcuMDcyOXptLTkuMDIyIDEyLjYwODFhNC40NzU1IDQuNDc1NSAwIDAgMS0yLjg3NjQtMS4wNDA4bC4xNDE5LS4wODA0IDQuNzc4My0yLjc1ODJhLjc5NDguNzk0OCAwIDAgMCAuMzkyNy0uNjgxM3YtNi43MzY5bDIuMDIgMS4xNjg2YS4wNzEuMDcxIDAgMCAxIC4wMzguMDUydjUuNTgyNmE0LjUwNCA0LjUwNCAwIDAgMS00LjQ5NDUgNC40OTQ0em0tOS42NjA3LTQuMTI1NGE0LjQ3MDggNC40NzA4IDAgMCAxLS41MzQ2LTMuMDEzN2wuMTQyLjA4NTIgNC43ODMgMi43NTgyYS43NzEyLjc3MTIgMCAwIDAgLjc4MDYgMGw1Ljg0MjgtMy4zNjg1djIuMzMyNGEuMDgwNC4wODA0IDAgMCAxLS4wMzMyLjA2MTVMOS43NCAxOS45NTAyYTQuNDk5MiA0LjQ5OTIgMCAwIDEtNi4xNDA4LTEuNjQ2NHpNMi4zNDA4IDcuODk1NmE0LjQ4NSA0LjQ4NSAwIDAgMSAyLjM2NTUtMS45NzI4VjExLjZhLjc2NjQuNzY2NCAwIDAgMCAuMzg3OS42NzY1bDUuODE0NCAzLjM1NDMtMi4wMjAxIDEuMTY4NWEuMDc1Ny4wNzU3IDAgMCAxLS4wNzEgMGwtNC44MzAzLTIuNzg2NUE0LjUwNCA0LjUwNCAwIDAgMSAyLjM0MDggNy44NzJ6bTE2LjU5NjMgMy44NTU4TDEzLjEwMzggOC4zNjQgMTUuMTE5MiA3LjJhLjA3NTcuMDc1NyAwIDAgMSAuMDcxIDBsNC44MzAzIDIuNzkxM2E0LjQ5NDQgNC40OTQ0IDAgMCAxLS42NzY1IDguMTA0MnYtNS42NzcyYS43OS43OSAwIDAgMC0uNDA3LS42Njd6bTIuMDEwNy0zLjAyMzFsLS4xNDItLjA4NTItNC43NzM1LTIuNzgxOGEuNzc1OS43NzU5IDAgMCAwLS43ODU0IDBMOS40MDkgOS4yMjk3VjYuODk3NGEuMDY2Mi4wNjYyIDAgMCAxIC4wMjg0LS4wNjE1bDQuODMwMy0yLjc4NjZhNC40OTkyIDQuNDk5MiAwIDAgMSA2LjY4MDIgNC42NnpNOC4zMDY1IDEyLjg2M2wtMi4wMi0xLjE2MzhhLjA4MDQuMDgwNCAwIDAgMS0uMDM4LS4wNTY3VjYuMDc0MmE0LjQ5OTIgNC40OTkyIDAgMCAxIDcuMzc1Ny0zLjQ1MzdsLS4xNDIuMDgwNUw4LjcwNCA1LjQ1OWEuNzk0OC43OTQ4IDAgMCAwLS4zOTI3LjY4MTN6bTEuMDk3Ni0yLjM2NTRsMi42MDItMS40OTk4IDIuNjA2OSAxLjQ5OTh2Mi45OTk0bC0yLjU5NzQgMS40OTk3LTIuNjA2Ny0xLjQ5OTdaIi8+PC9zdmc+&labelColor=6272a4)](https://github.com/openai/codex)
[![Grok Build](https://img.shields.io/badge/Grok_Build-2.0.30-50fa7b?logo=x&logoColor=white&labelColor=6272a4)](https://x.ai/cli)
[![Antigravity](https://img.shields.io/badge/Antigravity-1.6.7-8be9fd?logo=google&logoColor=white&labelColor=6272a4)](https://antigravity.google)

---

A Pi extension that loads Claude Code, Codex, Grok Build and Antigravity rules, skills, commands,
hooks and subagents into [Pi](https://pi.dev), and adds session goals.

---

</div>

## Install

```sh
pi install git:github.com/scottdraper8/rosetta-pi
```

## What it loads

- Rules and instruction files, such as `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` and each harness's
  rules folders, added to Pi's system prompt.
- Skills and commands from each harness's folders, listed with Pi's own.
- Hooks, run at the matching Pi events with each harness's input and reply format.
- Subagents defined for Claude Code, Codex, Grok Build or Antigravity, run through
  [pi-subagentura](https://github.com/lmn451/pi-subagentura) when it is installed.

## Project trust

Hooks, skills, commands and subagents from a project can run commands, so Rosetta loads them only
after you trust the project. It asks the first time a repository has any; `/rosetta trust` and
`/rosetta untrust` change the answer. Rules always load.

## Choosing what loads

Skills a harness ships with itself stay out of Pi: the folders Codex and Grok write their own
skills to, `$CODEX_HOME/skills/.system`, `$GROK_HOME/bundled/skills` and
`$GROK_HOME/managed-skills`, are left out. Both
harnesses count anything in those folders as bundled, a skill you put there by hand included, and
so does Rosetta. Claude Code's and Antigravity's built-in skills live inside those programs, so
there is nothing to load. Everything else loads.

`/rosetta imports` lists every skill, command, rule, hook and subagent Rosetta found, with its
harness and file, including a subfolder's Claude Code rules and skills that load once a file there
is used. Space turns an item on or off, typing searches, and the first row turns
provider-bundled skills on or off together. Choices are saved in `rosetta/imports.json` in Pi's
agent directory (`~/.pi/agent` by default).

## Commands

| Command | What it does |
| --- | --- |
| `/rosetta` | Shows what loaded from each harness, what was skipped, and why |
| `/rosetta imports` | Turns individual skills, commands, rules, hooks and subagents on or off |
| `/goal set <objective>` | Sets a goal and starts working on it |
| `/goal pause`, `/goal resume`, `/goal cancel` | Changes the goal's status |
| `/goal import` | Continues a goal from another harness in this repository |
| `/goal import <session id>` | Continues a paused goal from another Pi session |
| `/exit` | Exits Pi |
| `/clear`, `/reset` | Starts a fresh session |
| `/rename <name>` | Names the session |
| `/branch` | Copies the conversation into a new session |
| `/effort <level>` | Sets the thinking level; with no level, shows it |

To carry a goal into a fresh session: `/goal pause`, `/session` to note its ID, `/new`,
`/goal import <ID>`, then `/goal resume`.

## License

[AGPL-3.0-only](LICENSE)
