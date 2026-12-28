<!-- markdownlint-disable-next-line MD041 -->
<div align="center">

# Rosetta Pi

[![Pi](https://img.shields.io/badge/Pi-1.11.0+-ff79c6?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA1NjAgNTYwIj48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTQyMCAyODBIMjgwVjE0MEgxNDBWMjgwSDI4MFY0MjBIMTQwVjU2MEgwVjBINDIwVjI4MFoiLz48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTU2MCA1NjBINDIwVjI4MEg1NjBWNTYwWiIvPjwvc3ZnPg==&labelColor=6272a4)](https://pi.dev)
[![Claude Code](https://img.shields.io/badge/Claude_Code-2.1.358-ffb86c?logo=claude&logoColor=white&labelColor=6272a4)](https://docs.claude.com/en/docs/claude-code)
[![Codex](https://img.shields.io/badge/Codex-0.180.0-f1fa8c?logo=openai&logoColor=white&labelColor=6272a4)](https://github.com/openai/codex)
[![Grok Build](https://img.shields.io/badge/Grok_Build-2.0.30-50fa7b?logo=x&logoColor=white&labelColor=6272a4)](https://x.ai/cli)
[![Antigravity](https://img.shields.io/badge/Antigravity-1.6.4-8be9fd?logo=google&logoColor=white&labelColor=6272a4)](https://antigravity.google)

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

## Commands

| Command | What it does |
| --- | --- |
| `/rosetta` | Shows what loaded from each harness, what was skipped, and why |
| `/goal set <objective>` | Sets a goal and starts working on it |
| `/goal pause`, `/goal resume`, `/goal cancel` | Changes the goal's status |
| `/goal import` | Continues a goal from another harness in this repository |
| `/goal import <session id>` | Continues a paused goal from another Pi session |

To carry a goal into a fresh session: `/goal pause`, `/session` to note its ID, `/new`,
`/goal import <ID>`, then `/goal resume`.

## License

[AGPL-3.0-only](LICENSE)
