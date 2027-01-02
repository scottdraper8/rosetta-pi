---
name: rosetta-debug
description: Diagnose rosetta-pi, the Pi extension that loads Claude Code, Codex, Grok Build and Antigravity rules, skills, commands, hooks, agents and goals. Use when a harness file is not loading, a hook does not fire or behaves unexpectedly, a goal import fails, or the user asks how rosetta handles something.
---

# Debugging rosetta-pi

1. Ask the user to run `/rosetta status`, or ask for its output. It lists the trust decision, each
   harness and its target version, the rules loaded and skipped with reasons, skill folders,
   commands, duplicates left out, hooks that run, run once or are withheld, hooks not run with the
   reason, agents, and discovery problems. `/rosetta` itself turns items on or off.
2. Check project trust first. An undecided or untrusted project withholds project hooks, skills,
   commands and agents; rules always load. `/rosetta trust` saves trust; Pi's own saved decision
   takes precedence.
3. Skills and commands are discovered at session start and on `/reload`; hooks and agents follow a
   changed trust decision at once.
4. Find the harness's rule for the behavior in [reference.md](reference.md): where files are read,
   events and payloads, tool names, matchers, output and exit codes, how hooks combine, the
   process environment, goals, and the section "Where Rosetta differs from each harness".
5. A behavior that looks wrong may be a recorded divergence. In the rosetta-pi repository,
   `evidence/<harness>.json` holds each upstream fact with its source, and
   `evidence/conformance/<harness>.json` says whether rosetta conforms, diverges or does not
   support it, and where the code is.

Report the `/rosetta status` lines that explain the problem, the harness rule that applies, and
whether the fix is a user setting (trust, a harness switch, a file location, an item turned off in
`/rosetta`) or a rosetta change.
