# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning: [SemVer](https://semver.org/).

## [0.1.1] — unreleased

Security fixes from an internal code review of 0.1.0 (not an independent audit). Upgrading is recommended for anyone
using approvals, async validators or timeouts. Some fixes reject inputs that 0.1.0 accepted: see "Changed".

### Fixed
- **Approvals with async validators** (F1): a `validate` function or `parse()` returning a Promise is now awaited. In 0.1.0
  the Promise itself was hashed, so every params hash was the same and an approval could be reused with different params.
- **Ambiguous parameter hashing** (F2): `canonical()` / `hashOf()` now accept only JSON data and throw on Date, Map, Set,
  BigInt, NaN/Infinity, functions, class instances, symbol keys and cycles. In 0.1.0 these collapsed to `{}`, so different
  values shared one hash. Such params are now denied with `invalid_params`; convert them in your validator.
- **Unbounded approval requests** (F3): approval requests now count against the principal's rate limit and are capped by
  `maxPendingApprovals` (default 20, per principal or per Mandate). Expired requests are marked and old decided ones pruned.
- **Uncertain cost released on timeout** (F4): a timeout, or an error with `costUncertain: true`, now charges the full
  reservation by default (`uncertainCost: "estimate"`), because the provider may already have billed. Opt out per action
  with `uncertainCost: "zero"`. A known `costCents` on the error still wins.
- **Mutable params** (F6): the handler now receives a deep-frozen plain snapshot of the validated params, the same value
  that was hashed and approved. Later changes by the caller no longer reach the handler.
- A throwing `estimateCents` function is now denied and logged instead of escaping unlogged.
- The kill switch and principal status are re-checked after an async validator returns.

### Added
- **Ledger checkpoints** (F5): `mandate.checkpoint(adminId)` records a checkpoint and returns `{ seq, hash, at }`;
  `verify({ checkpoints })` / `verifyChain(entries, { checkpoints })` detect a truncated tail or a fully rewritten ledger,
  **provided the checkpoint is stored somewhere the ledger writer cannot change**. The hash chain alone still detects only
  partial edits, removals and reordering.
- `snapshot()` export; `uncertainCost` action option; `maxPendingApprovals` principal and Mandate option.

### Changed
- Params are deep-copied with `structuredClone` before validation, so the caller cannot change them while an async
  validator runs. Params that cannot be copied (functions, symbols) are denied. Class instances are copied as plain
  objects with their own data, as `structuredClone` does.
- After validation, params must be JSON data (see F2): convert Dates, Maps, Sets and BigInts in your validator.
- Handlers can no longer mutate `params` (they are frozen).
- Results that are not JSON data still complete; their `resultHash` in the ledger is `null`.
- Overhead per call measured at about 18 µs instead of 15–16 µs (MemoryStore, Apple M3, Node 26).

## [0.1.0] — 2026-12-13

### Added
- `Mandate` policy engine: principals (agent, service, human), levels 0–4, explicit action allow-lists, kill switch, suspension.
- Budgets in cents per principal and per scope, with reservation before execution and settlement of the real cost after.
- Human approvals bound to principal, action, scope and parameter hash; single use; expiry; requester cannot approve.
- Per-principal sliding-window rate limits; handler timeouts with `AbortSignal`.
- Hash-chained audit ledger with `verify()`, secret redaction, `MemoryStore` and `JsonlFileStore`.
- Adapters: `costCentsFromLiteLLM`, `guardTool` for MCP tool callbacks.
- TypeScript declarations, examples, tests, CI.
