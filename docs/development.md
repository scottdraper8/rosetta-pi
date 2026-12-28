# Development

Contributor and agent documentation. [ROADMAP.md](../ROADMAP.md) lists work not done yet, and the
[rosetta-debug skill](../skills/rosetta-debug/reference.md) holds the full behavior reference.

## Evidence

Every upstream fact Rosetta depends on is a claim in `evidence/<system>.json` (`claude`, `codex`,
`grok`, `antigravity`, `pi`; the pi-subagentura contract is recorded with `pi`). A claim quotes the
upstream artifact that establishes it (source at a commit, an npm package, a documentation page, or
a release binary) and states what the evidence does not establish.
`evidence/conformance/<unit>.json` records Rosetta's disposition for each claim (`conforms`,
`diverges`, `unsupported`, `not-applicable`), a note, and the code that implements it.

`node scripts/check-evidence.ts` validates the ledgers and conformance files against their schemas
and checks that every claim has exactly one conformance entry, that every cited code site declares
its symbol, that every claim marked for testing is named by a test title, and that each harness's
`target` names a reviewed artifact version and the ledger's latest docs retrieval date. Tests name
the claims they support and use oracles independent of Rosetta's code; see
[testing.md](testing.md).

`node scripts/watch-upstream.ts` compares each cited artifact with its upstream source and reports
which claims need review when one changes; a weekly workflow runs it.
[maintenance.md](maintenance.md) describes the ledger format, the watch, and the review procedure.

## Setup

Requires Node.js 22.19 or later, pnpm 12.18.0, pre-commit 4.7.0, and unstale.

```sh
pnpm install
pre-commit install
pnpm run check
```

`pnpm run check` runs the dependency and workflow policy check, the evidence check, Biome and
markdownlint, the TypeScript compiler, and the tests. `pnpm run audit` audits the lockfile and
`pnpm run check:overrides` reports security overrides that no longer change what resolves; CI runs
both, and SECURITY.md describes the dependency policy. `pre-commit run --all-files` runs the policy
check, Biome, markdownlint, the TypeScript compiler, the evidence check and the tests, plus the
unstale advisory check, gitleaks, actionlint and the standard pre-commit file checks. CI also
typechecks against Pi 1.11.0, the oldest Pi Rosetta runs on, and runs the sensitivity probes
described in [testing.md](testing.md).

## Release

Pushing a `vX.Y.Z` tag that matches `package.json` and points at a commit on `main` publishes the
package to npm with provenance through npm trusted publishing. The repository is registered as the
package's trusted publisher on npmjs.com before the first tag.
