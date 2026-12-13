# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning: [SemVer](https://semver.org/).

## [0.1.0] — unreleased

### Added
- `Mandate` policy engine: principals (agent, service, human), levels 0–4, explicit action allow-lists, kill switch, suspension.
- Budgets in cents per principal and per scope, with reservation before execution and settlement of the real cost after.
- Human approvals bound to principal, action, scope and parameter hash; single use; expiry; requester cannot approve.
- Per-principal sliding-window rate limits; handler timeouts with `AbortSignal`.
- Hash-chained audit ledger with `verify()`, secret redaction, `MemoryStore` and `JsonlFileStore`.
- Adapters: `costCentsFromLiteLLM`, `guardTool` for MCP tool callbacks.
- TypeScript declarations, examples, tests, CI.
