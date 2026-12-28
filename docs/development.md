# Development

- [maintenance.md](maintenance.md): the evidence ledger, the upstream watch and review.
- [testing.md](testing.md): the testing policy.
- [../ROADMAP.md](../ROADMAP.md): open work.
- [../skills/rosetta-debug/reference.md](../skills/rosetta-debug/reference.md): the behavior
  reference.

## Setup

Requires Node.js 22.19 or later, pnpm 12.18.0, pre-commit 4.7.0, and unstale.

```sh
pnpm install
pre-commit install
pnpm run check
```

`pnpm run check` runs the policy check, the evidence check, Biome, markdownlint, the TypeScript
compiler and the tests. `pre-commit run --all-files` adds the unstale advisory check, gitleaks,
actionlint and the standard file checks. `pnpm run audit` and `pnpm run check:overrides` cover
dependencies (see SECURITY.md). CI also typechecks against Pi 1.11.0 and runs the sensitivity
probes.

## Release

Pushing a `vX.Y.Z` tag that matches `package.json` and points at a commit on `main` publishes the
package to npm with provenance through npm trusted publishing.
