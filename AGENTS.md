# Repository rules

- Keep code, documentation, and metadata current-state only. Do not describe earlier designs or
  migrations.
- Avoid code comments unless they record something non-obvious that the code cannot express.
- Pin every dependency, GitHub Action, and pre-commit hook to an exact version or full commit SHA.
- Change `main` only through pull requests; it accepts no direct pushes.
- Run `pre-commit run --all-files` before committing. Never bypass hooks with `--no-verify` or
  `SKIP`.
- Keep contribution metadata attribution-neutral: branch names, commit messages, trailers, and pull
  requests must not credit or name a generative assistant.
- Follow `docs/testing.md` when adding or changing tests: every test title starts with the claim
  ids it supports and names an oracle independent of rosetta's code.
