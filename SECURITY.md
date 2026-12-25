# Security policy

## Report a vulnerability

Report a suspected vulnerability privately through the repository's **Security** tab, using
**Report a vulnerability**. Do not open a public issue. Include the affected version or commit, the
smallest reproduction you can share, and the impact you observed. Leave out real conversations,
credentials, and other private data.

## Supported versions

Fixes target the latest release.

## Supply chain

- The npm package contains only its TypeScript source, README, and license. It has no runtime
  dependencies; the Pi packages it uses are peer dependencies supplied by Pi.
- Development dependencies, GitHub Actions, and pre-commit hooks are pinned to exact versions or
  full commit SHAs, and CI installs Python tooling from hash-pinned requirements. pnpm installs only
  releases at least a day old and runs no dependency build scripts.
- Dependabot opens security-update pull requests only, and an npm update replaces an exact pin
  with another exact pin. Nothing merges automatically.
- A vulnerable transitive dependency is fixed with an exact pnpm override in
  `pnpm-workspace.yaml`, recorded in `.github/security-overrides.json` with its advisory, reason
  and expiry date. CI audits the lockfile, fails on any moderate or higher advisory, and fails when
  an override has expired or no longer changes what resolves, so it is removed once upstream ships
  the fix. A weekly run repeats the audit and the override check on `main`.
- Every workflow job starts with StepSecurity Harden-Runner and blocks unlisted network egress.
- Releases publish from a `vX.Y.Z` tag on `main` through the `npm` environment, which requires the
  maintainer's approval, with npm provenance.
- `main` accepts changes only through pull requests that pass CI and CodeQL, and release tags
  cannot be moved or deleted.
