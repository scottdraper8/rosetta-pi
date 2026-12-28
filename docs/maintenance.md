# Upstream evidence maintenance

Rosetta emulates other harnesses inside Pi. What each harness does upstream is recorded as claims
in the evidence ledger, `evidence/<system>.json` for `claude`, `codex`, `grok`, `antigravity` and
`pi`. Each claim quotes the upstream artifacts that establish it, and each artifact records the
identity it was reviewed at. The upstream watch reports when an identity no longer matches, and a
person reviews the change.

## Ledger

`evidence/ledger.schema.json` defines the files. A claim has:

- `id`: `CC-n` (Claude Code), `CX-n` (Codex), `GK-n` (Grok), `AG-n` (Antigravity), `PI-n` (Pi), or
  `X-n@<system>` for a cross-harness topic as it applies to one system. Ids are never reused.
- `claim`: the upstream behavior, in one or a few sentences.
- `status`: how strongly the cited evidence establishes the claim. `supported`: a primary source
  states or implements it at the cited identity. `partial`: part of it rests on inference (for
  example a field name recovered from binary strings). `unknown`: the evidence cannot settle it.
- `evidence`: the artifact, the file inside it for `git` and `npm` artifacts, a locator, and a
  verbatim quote of at most 300 characters. For binaries, `view` marks quotes taken from a
  disassembly or a decoded protobuf descriptor of the binary's bytes instead of its raw bytes.
- `limits`: what the evidence does not establish.
- `verification`: `test` when a test whose title starts with the id checks rosetta against the
  claim, `ledger` when the claim is kept current only by review.
- `reviewedAt`: when the claim was last reviewed, as a UTC timestamp.

Rosetta's own disposition for each claim (`conforms`, `diverges`, `unsupported`, `not-applicable`)
and the code that implements it live in `evidence/conformance/<unit>.json`, validated by
`evidence/conformance.schema.json`. Pi claims belong to `engine.json`, harness claims to the
harness's file. Each entry has a `disposition`, a `note` (optional only for `conforms`), and
`sites`, a list of `{file, symbol}` naming the code (required for `conforms` and `diverges`).
A `diverges` or `unsupported` note says why the difference is kept: a sentence starting
`Deliberate:` for a choice rosetta makes, or `Not reproducible in Pi:` for upstream behavior Pi
cannot express. Any other difference is a defect to fix.

Artifact kinds and the identity the watch compares:

| Kind | Identity | Watch observes |
| --- | --- | --- |
| `git` | `repo`, `revision`, `tag`, and the git blob sha of each cited file at `revision` | the commit of the latest release (`unknown` when it is a draft or prerelease or its tag does not match `tagPattern`), or the head of `branch`; when the commit is not `revision` or the tag is not `tag`, the blob sha of each cited file there |
| `npm` | `package`, `version`, registry `integrity`, sha256 of each cited file in the tarball | `latest` and its `dist.integrity`; at the reviewed version, a different integrity requires review; otherwise the sha256 of each cited file in the latest tarball, whose sha512 must equal `dist.integrity` |
| `docs` | `url`, `retrieved`, `normalization`, sha256 of the normalized body | the same normalization of the current body, which must be `text/markdown` or `text/plain` |
| `binary` | `name`, `version`, `platform`, `url`, `member`, sha256 of the reviewed file | the version named by the vendor's pointer (`watch.versionUrl`, the single version captured by every match of `watch.pattern`); binaries are not downloaded |
| `local` | a `package.json` key path and the npm artifact it must equal | the pinned version in `package.json` |
| `capture` | the `binary` artifact and `version` it ran, `captured` date, the `script` that records it, sha256 of each file under `evidence/captures/<name>/` | the version of its `binary` artifact; once that moves on, the capture must be recorded again |
| `installed` | the `binary` artifact and `version` that installed it, the `root` it was read from, sha256 of each cited file | the version of its `binary` artifact, as for `capture` |

A `capture` artifact holds what a real run of the pinned harness did. `scripts/capture/grok.ts`
runs each scenario with `grok -p` in a scratch git project, with `HOME` set to a scratch folder,
a scrubbed environment and its own leader socket, records every hook's input and reply through
`scripts/capture/recorder.mjs`, and writes the normalized result (paths, ids, timestamps and
volatile numbers replaced by placeholders) to `evidence/captures/grok-capture/<scenario>.json`. It
then rewrites the artifact's `version`, `captured` date and file hashes. Resource scenarios lay
out instruction files, skills, commands and agents, optionally with no repository, no trust grant,
`core.worktree` or a scratch `GROK_HOME`, and record `grok inspect --json` and the init message of
a `grok -p` run. Run it with scenario names to record only those, after installing
the binary version the ledger names and signing in:

```sh
node scripts/capture/grok.ts lifecycle file-tools
```

Hook scenarios use the signed-in account's model quota; `grok inspect` uses none. When the watch
reports a new Grok version, review the binary artifact, install that version, record every scenario
again, and review the claims and tests that cite a changed capture.

`scripts/capture/claude.ts` records Claude Code the same way into
`evidence/captures/claude-capture/`, running `claude -p --output-format stream-json --verbose` on
`CAPTURE_MODEL` (default `haiku`) with one short prompt per scenario. Each run gets a scratch
project and a scratch `HOME` under the system temp folder; Claude Code loads no CLAUDE.md for a
project under its own `/tmp/claude-<uid>/` folder, so the scratch tree stays out of it. The scratch
`HOME` holds user settings that turn off claude.ai skill and plugin sync and connectors, and links
to the real login keychain (`~/Library/Keychains` on macOS, `~/.claude/.credentials.json`
elsewhere) so the signed-in account answers without the user's settings, hooks or memory. Hooks
are exec-form handlers that run `scripts/capture/recorder.mjs` with a mark naming the settings file
they came from, so a reply table can answer per file and the capture shows which files' hooks ran.
Besides hook input, environment and replies, the script reads the run's transcript under the
scratch `HOME` for what reached the model: the instructions, nested-memory, skill-listing,
agent-listing and hook attachments, and the request text, keeping only entries that hold planted
`PLANT-` markers. The transcript carries the account's email address, so the script refuses to
write a capture that holds an email address or `userEmail`. Point `CLAUDE_BIN` at the binary of the
pinned version, unpacked from its npm platform package, and run it with scenario names to record
only those:

```sh
CLAUDE_BIN=/path/to/package/claude node scripts/capture/claude.ts lifecycle file-tools
```

`CAPTURE_ATTEMPTS` (default 3) retries a scenario whose run did not show what it was written to
show, and `CAPTURE_FAILED_DIR` keeps each failed attempt for inspection. A run that hits an API
error, such as a usage limit, fails instead of recording.

`scripts/capture/codex.ts` records `codex-capture` the same way, with the helpers the capture
scripts share in `scripts/capture/common.ts`. Each scenario gets a scratch `CODEX_HOME` holding
only its `config.toml` (model, effort, the scenario's settings and the project's `trust_level`)
and hook files, a scratch `HOME` and git project, and an environment of `PATH`, `HOME`,
`CODEX_HOME`, `USER`, `SHELL`, `LANG`, `TERM` and `TMPDIR`, plus `CAPTURE_DIR` and
`CAPTURE_ENV=all`, with which the recorder keeps each hook's whole environment apart from those
two. The script copies `~/.codex/auth.json` into the scratch `CODEX_HOME` with mode 600 for the
run, writes a refreshed copy back only when the original is unchanged, and deletes the copy
afterwards. It trusts hooks as Codex's TUI does, through `codex
app-server`: `hooks/list` reports each hook's key, `currentHash` and trust status, and
`config/batchWrite` stores `hooks.state.<key>.trusted_hash`. It stops if any listed hook comes from
outside the scratch folders, so the user's own hooks never run. A scenario's `lateConfig` is
appended after trust is recorded, which is how the `features` switches are captured. Hook
scenarios then run `codex exec --json` with one short prompt; resource scenarios record
`codex debug prompt-input`, which calls no model. `CAPTURE_MODEL` and `CAPTURE_EFFORT` choose the
model (default `gpt-6-luna` at `low`), and `CODEX_BIN` the binary:

```sh
node scripts/capture/codex.ts lifecycle trust-hashes
```

The `trust-hashes` scenario lists hooks with literal commands and runs nothing, so its hashes can be
recomputed from the capture. An `installed` artifact names
files a harness installs beside its binary, such as Grok's user guide in
`~/.grok/docs/user-guide`; review them against the binary version that wrote them.

`markdown-v1` normalization: decode UTF-8, drop a byte-order mark, convert CRLF and CR to LF, strip
trailing spaces and tabs from every line, drop trailing blank lines, end with one LF.

## Checks

```sh
node scripts/check-evidence.ts --ledger-only
node scripts/check-evidence.ts
```

`--ledger-only` validates the ledger files against the schema and checks that ids are well formed,
unique and filed under their system, that every cited artifact and file exists, and that every
artifact and file is cited. Evidence names a `file` exactly when its artifact is `git`, `npm`,
`capture` or `installed`, `view` appears only on binary evidence, no claim cites a `local` pin, and
each `local` pin names an `npm` artifact of the same package. A `capture` or `installed` artifact
names a `binary` artifact at its own version; a capture's folder holds exactly its listed files,
each with its recorded sha256, and every quote that cites one is in it. The full check also
validates the conformance files, requires exactly one conformance entry per claim, filed under its
system, for a claim that exists, checks that every site's file exists and declares its symbol, that
test
titles and sensitivity mutants name only known ids, that every `verification: "test"` claim
has a test, and that each `src/harnesses/<system>/profile.ts` `target` names the version or revision
of one of its ledger's binary, npm or git artifacts and, as `docsRetrieved`, the latest `retrieved`
date of its docs artifacts. The full check runs only when the ledger checks pass.

## Watch

```sh
node scripts/watch-upstream.ts
node --test scripts/watch-upstream.test.ts
```

The `Upstream watch` workflow runs both weekly and on manual dispatch with `contents: read`, under
StepSecurity egress blocking. It writes a step summary and creates no issues or pull requests.
`GITHUB_TOKEN` is optional locally; without it GitHub allows 60 API requests an hour, enough for a
run in which the tracked refs have not moved.

Requests are GET only, to `api.github.com`, `registry.npmjs.org`, `code.claude.com`,
`learn.chatgpt.com`, `antigravity.google`, `docs.grok.com`, `x.ai` and
`antigravity-cli-auto-updater-974169037036.us-central1.run.app` (the release manifest Antigravity's
installer reads). Redirects are errors and nothing is retried. Each request has 10 seconds and the
run 120 seconds; responses are capped at 512 KiB and npm tarballs at 32 MiB; at most three
artifacts are observed at once. An empty, malformed, truncated, oversized or unfamiliar response is
never `unchanged`.

| Outcome | Exit code | Meaning |
| --- | --- | --- |
| `unchanged` | 0, only if every artifact is unchanged | The observed identity matches the reviewed one. This says nothing about files or behavior the ledger does not cite. |
| `review-required` | 1 | An identity or a local pin differs. The report lists the claims citing the artifact and links to the change. |
| `check-unavailable` | 2 | Network error, redirect, timeout, failed body read or non-success status. |
| `unknown` | 2 | Unfamiliar or malformed response, a non-https URL or a host outside the allowlist, an invalid ledger, or an unexpected error. |

Exit code 2 takes precedence over 1, and the watch also exits 2 when it observes nothing or is given
any argument. It has no acceptance or write mode.

## Review

For each `review-required` artifact:

1. Read the upstream change through the report's links: the compare view for a repository, the
   package's code tab for npm, the page itself for documentation, the vendor's release notes for a
   binary.
2. Re-check every claim the report lists. Each quote must still appear verbatim in the new
   content, and the claim, its status and its limits must still describe what the new content
   shows. For a binary, obtain the new build, check its integrity against the vendor's published
   checksum or signature where one exists, and re-derive the quotes from its bytes.
3. In one reviewed commit, update the artifact's identity, `reviewedAt` and `reviewNote`, and every
   affected claim (new quote, locator, status, limits, `reviewedAt`). Compute identities from the
   content you read: `git rev-parse <commit>:<path>` for blob shas, the registry's `dist.integrity`
   and `shasum -a 256` of each cited tarball file, the `markdown-v1` sha256 of the page body. The
   watch report shows the identities it observed; use them only after confirming they match what
   you reviewed.
4. Move the harness profile's `target` to the reviewed version and docs date. If rosetta's
   behavior must change, change the code, its conformance entry and its tests in the same commit.
5. Run `node scripts/check-evidence.ts` and the watch again.

A local pin that differs from its npm artifact means the Pi dev pin moved: review the Pi claims
against the new version and move the Pi npm artifacts to it in the same commit as the pin.

For `check-unavailable` or `unknown`, restore access or fix the ledger and run the watch again. A
failed observation is never a baseline.
