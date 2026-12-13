# AGENTS.md

Instructions for AI coding agents (Codex, Claude Code, OpenCode, Copilot…) working on this repository.

## Project

KARS Mandate: a dependency-free Node.js (>= 22, ESM) library that gates AI agent actions behind permissions,
budgets, human approvals and a hash-chained audit ledger. Read `docs/ARCHITECTURE.md` before changing `src/`.

## Commands

- Test: `npm test` (node:test, no install step needed)
- Examples: `npm run examples`
- There is no build step and no linter dependency. Keep it that way unless a maintainer agrees.

## Rules

1. **Do not add runtime dependencies.** Built-in Node.js modules only.
2. **Never weaken a security check** (permission, level, approval binding, budget reservation, redaction, ledger chaining) to make something pass. If a check seems wrong, stop and explain it in the PR.
3. **Every decision path writes a ledger entry**, including denials and failures. Add a test that asserts it.
4. **Tests first for bug fixes.** Each change ships with tests in `test/`. All tests must pass.
5. **Keep `src/index.d.ts` in sync** with any public API change, and update `CHANGELOG.md`.
6. **No secrets, tokens, real customer data or internal hostnames** in code, tests, examples or docs.
7. **Small, focused diffs.** Do not reformat unrelated code.
8. Public API, error codes and ledger format changes need a maintainer's approval in the PR description.
