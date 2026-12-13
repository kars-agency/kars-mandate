# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Ground rules

- **Security first.** Never weaken a check to make a test pass. Every new decision path must be logged to the ledger.
- **No runtime dependencies.** Node.js built-ins only. Dev tooling stays out of `src/`.
- **Tests with every change.** A bug fix starts with a failing test. Run `npm test` and `npm run examples` before opening a pull request.
- **Small pull requests.** One topic per PR, with a short description of the behaviour change.
- **No secrets, no real data.** Use made-up ids and amounts in tests and examples.

## Developer Certificate of Origin

By contributing you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/).
Sign off each commit:

```bash
git commit -s -m "fix: release reservation when the validator throws"
```

## Development

```bash
node --version   # 22 or newer
npm test
npm run examples
```

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`.

## AI-assisted contributions

AI-assisted changes are welcome. You remain responsible for every line: read it, test it, and follow [AGENTS.md](AGENTS.md).
