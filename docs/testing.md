# Testing policy

Rosetta's tests produce evidence that rosetta behaves inside Pi the way each emulated harness
behaves upstream. The upstream behavior is recorded as claims in the evidence ledger
(`docs/maintenance.md`); a test checks rosetta against a claim, and its value lies in the oracle it
uses and in the wrong implementations it would catch.

The policy follows evidence-governed testing: derive oracles from documented contracts before
looking at the implementation, keep observations apart from verdicts, state what every substitute
leaves out, and challenge consequential checks with plausible faults.
It draws on three documents, which share its vocabulary: the claim as proposition, exercised
domain, included reality, oracle, sensitivity and provenance; mechanism, actuality, intent and
correctness kept apart; evidence proportionate to a claim's scope; substitution as an evidence
boundary; mutation as a sensitivity check; unknown as a valid result; and no coverage or count
targets.

- *Evidence-Governed Agentic Reverse Engineering: Behavioral Evidence, Claim Calibration, and an
  Empirical Research Program for Autonomous Codebase Investigation*, working research synthesis,
  October 2026.
- *Interrogating the Codebase: A Critical Synthesis of Evidence for Behavioral Comprehension of
  Existing Software Systems*, critical integrative research synthesis, September 2026.
- *Behavioral Testing Overhaul Protocol for Autonomous Coding Agents*, prototype methodology.

## Claims and test titles

Every test title under `tests/` that supports claims starts with their ids, followed by a colon,
and names its oracle:

```text
CX-33 CX-19: a Codex PreToolUse hook that exits 2 with empty stderr is a failure, not a block
(oracle: codex-rs/hooks/src/events/pre_tool_use.rs:285-298)
```

A claim whose `verification` is `test` must be named by at least one test title, and every id a
title names must exist in the ledger. `scripts/check-evidence.ts` enforces both, and also checks
the ids in `tests/sensitivity/mutants.ts`. A test that supports no claim needs a consequential
reason to exist; the reason belongs in its title as `(reason: …)`, which a test with ids also uses
when it records why it exists and has no upstream oracle. Suite (`describe`) titles only group
tests. The watch's own tests in `scripts/watch-upstream.test.ts` check tooling against
`docs/maintenance.md` and name no claims.

## Oracles independent of the implementation

Expected values come from the ledger's quoted upstream evidence or from upstream's own artifacts,
never from rosetta's code:

- Upstream artifacts live under `tests/fixtures/upstream/<system>/` with a `provenance.json` that
  records the source URL, the revision or version, and a sha256 (plus the git blob sha for git
  sources). Copied files are byte-for-byte copies; when a repository hook normalized one (a final
  newline), the provenance records both hashes. Transcribed vectors name the file and line range
  they came from.
- Proprietary upstream files are not vendored. Where only a field list matters, the fixture holds
  the names the ledger quotes and its provenance points at the artifact and its hash.
- When a check needs an upstream algorithm, the tests carry their own port, checked against
  upstream's output before anything relies on it (the Codex trust hash in `tests/support/codex.ts`
  against the `currentHash` values in the `trust-hashes` capture).
- Relational oracles are preferred where an absolute value is not published: two declarations
  Codex hashes equally must both be admitted by one trusted hash.

Tests reach rosetta only through its public surfaces: the extension's default export loaded into
real Pi, and the `Harness` objects exported by `src/harnesses/<id>/index.ts` with the contract in
`src/harnesses/types.ts`. They do not import engine internals, except two unit checks that load one
module each through `tests/support/source.ts`: `execHook` (`src/hooks/exec.ts`) for the timer range
and `supportsPi` (`src/pi.ts`) for the Pi floor.

## Observation and verdict

A test records what happened before it judges it. Hook scripts written by
`tests/support/recorder.ts` save their stdin, environment, working directory, argv and completion
order to files; the session helper records model requests, system prompts and tool results. The
assertions then compare those observations with the oracle.

Assertion messages say which kind of statement they make. A `precondition:` message checks
that the experiment is the intended one (Pi reports the folder trusted, the handler under test
was discovered). A `control:` message checks that the observed absence of an effect is not
vacuous (a user hook that needs no trust ran in the same session in which a project hook did
not). A test that can pass because nothing ran at all is not evidence.

## Evidence proportionality

Each layer establishes no more than its setup reaches:

- `tests/e2e/`: real Pi (`createAgentSession`, `SessionManager.inMemory()`, the pi-ai faux
  provider, Pi's own model registry), real `sh` hook scripts, a temporary `HOME` and real git
  repositories. Subagent tests load the pinned pi-subagentura from its package manifest, as Pi
  loads an installed package, and launch its subagents. Goal transfer tests store their sessions
  in files (`SessionManager.create()`) and reopen them in the same process. One scenario
  per file, so each file's process keeps its own `HOME`. These establish how rosetta behaves as a
  Pi extension.
- `tests/oracle/`: harness objects checked against upstream artifacts (schemas, scenario
  fixtures, test vectors, migrations, captured binary strings).
- `tests/unit/`: focused checks of grammars, parsing and single functions on real files or
  synthetic `ExecResult`s, where a full session adds nothing material to the claim.

No test runs an upstream harness binary. What a harness does upstream is established by the
ledger, including captures of real runs that `scripts/capture/` records locally; the tests
establish that rosetta matches the ledger. `tests/e2e/grok-captures.test.ts` replays captured Grok
runs in Pi and compares rosetta's hook input with the recorded input;
`tests/e2e/grok-resource-captures.test.ts` and `tests/unit/grok-agents.test.ts` lay out a captured
resource scenario's files and compare what rosetta loads with what `grok inspect` listed. `tests/e2e/claude-captures.test.ts`
replays captured Claude Code runs through the capture's own settings files and reply table, and
compares hook input, environment, the tool results and the text the model reads with the recording;
`tests/e2e/claude-resource-captures.test.ts` lays out a captured scenario's files and compares the
instructions, on-access memory, skills, commands and agents rosetta loads with what reached
Claude's model. `tests/e2e/codex-captures.test.ts` replays captured `codex exec` runs, with the
trust records Codex wrote rebuilt for the replay's own hook commands, and compares the hooks that
ran, their input and what the model read; its resource tests compare Pi's skills, instructions and
rosetta's agent roles with `codex debug prompt-input`. `tests/oracle/codex-trust-hash.test.ts`
checks the trust hash, the timeouts and the hook order against the hooks `codex app-server` listed.

## Substitution boundaries

| Substitute | Stands in for | Semantics it omits |
| --- | --- | --- |
| pi-ai faux provider | a model provider | real tool-call choices, streaming timing, provider errors |
| `SessionManager.inMemory()` | session files | persistence and resume across processes |
| recorder hook scripts | users' hook programs | everything but the recorded observation and the scripted output |
| temporary `HOME`, `CODEX_HOME`, `GROK_HOME` | the user's homes | existing user configuration and managed settings |
| synthetic `ExecResult` (unit checks) | a spawned hook | process timing, signals, output limits |
| captured schema strings, migrations, scenarios | the running harness | behavior the artifact does not encode |
| test UI context | Pi's interactive UI | rendering; it answers confirmations as set and records notifications, widgets and working messages |
| scripted `ctx.ui.custom` (`tests/support/tui.ts`) | Pi's terminal UI running a component | the terminal's size and colors, keys other than the raw sequences sent, and the reload Pi runs when asked (the test session refuses it) |

A claim whose truth depends on an omitted semantic is not settled by the substitute; it stays a
ledger-only claim or needs a different experiment.

## Sensitivity

`tests/sensitivity/mutants.ts` lists mutants, each a plausible wrong implementation tied to a
claim, and the tests that must fail under it. `node tests/sensitivity/run.ts [mutant ...]`
applies one mutant at a time to a temporary copy of `src/` (`ROSETTA_SOURCE_ROOT` points the
tests at the copy) and reports:

- `killed`: every named test failed by assertion.
- `survived`: a named test still passed; the test does not detect the defect it claims to.
- `invalid`: the probe shows nothing. The needle did not match exactly once, the wrapped module is
  missing, the run timed out or crashed, a named title matched no test or more than one, a named
  test did not run, failed for another reason (a hook or import error), or did not pass on the
  unmutated copy.

Needle mutants replace one exact text in a source file. Wrapper mutants replace a harness
module's export with a wrapped object, so the registry, `registerRosetta` and the oracle tests all
see the wrong behavior. An invalid probe is never counted as killed. `--timeout <ms>` bounds each
test file (default 300000). The runner exits 1 if any mutant survived, otherwise 3 if any was
invalid, 2 for an unknown mutant name, and 0 when every probe killed.

## Unknown is a valid result

A claim the evidence cannot settle stays `unknown` or `partial` in the ledger, and tests do not
assert past it. Where upstream fixes an effect but not its exact form, the assertion checks the
effect only (a continuation carries the hook's reason, without fixing the wording). A test is not
written to restate a quote when no local experiment reaches the behavior.

## No coverage or count targets

There is no coverage threshold and no target number of tests, assertions or cases. A new test is
added for a consequential claim with an independent oracle and a plausible defect it would catch;
a test that repeats another's oracle and defect is removed.

## Running

- `pnpm test` runs every `tests/**/*.test.ts` and `scripts/**/*.test.ts` file.
- `node --test tests/e2e/<file>.test.ts` runs one scenario.
- `node tests/sensitivity/run.ts` runs every sensitivity probe; CI runs both in
  `.github/workflows/test.yml`.
