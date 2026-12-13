# Architecture

## Components

| File | Responsibility |
|---|---|
| `src/mandate.js` | Policy engine: principals, actions, scopes, approvals, rate limits, budget reservation and settlement, kill switch |
| `src/ledger.js` | Canonical JSON, SHA-256 hash chain, chain verification, secret redaction |
| `src/stores.js` | Ledger storage: `MemoryStore`, `JsonlFileStore` (append + fsync, file mode 0600) |
| `src/adapters.js` | `costCentsFromLiteLLM`, `guardTool` for MCP tool callbacks |

No runtime dependencies. Only Node.js built-ins (`node:crypto`, `node:fs`, `node:path`).

## Execution lifecycle

1. **Identity and status.** Unknown principals and actions are denied. Suspended principals are denied. With the kill switch on, every non-human principal is denied.
2. **Permission and level.** The action must be in the principal's explicit list and the principal's level must be at least the action's level. Only humans may hold `*`.
3. **Validation.** The action's validator runs first and its return value becomes the parameters seen by the handler, the approval hash and the ledger. Extra fields can be stripped here.
4. **Approval** (if the action requires it). Without an `approvalId` a pending approval is created and returned. With one, it must be `approved`, unexpired, unused and match principal, action, scope and the parameter hash.
5. **Rate limit.** Sliding window per principal.
6. **Budget.** The estimate is checked against the principal budget and the optional scope budget, counting what is already reserved by in-flight executions, then reserved. The approval is marked as used only after the reservation succeeds.
7. **Handler.** Runs with an `AbortSignal` and a deadline. On success the reservation is released and the reported `costCents` (or the estimate, if none is reported) is charged. On failure only a cost attached to the error (`err.costCents`, for providers that bill failed calls) is charged.
8. **Ledger.** `execution.started`, then `execution.completed` (with cost, overrun flag and result hash, never the result itself) or `execution.failed`.

## Ledger format

Each entry: `seq, prev_hash, at, actor, event, action, target, detail, hash`, where
`hash = SHA-256(canonical JSON of every other field)` and `prev_hash` is the previous entry's hash
(`0…0` for the first). `verifyChain()` recomputes every hash and checks the links and the sequence.

This makes edits and deletions **detectable**, not impossible: whoever controls the file can rewrite the
whole chain. Anchor the latest hash somewhere the writer cannot change (a separate system, a signed
commit, object storage with retention lock) when that matters.

## Threat model (v0.1)

| Threat | Mitigation | Not covered |
|---|---|---|
| Agent calls an action it was not granted | Explicit allow-list per principal, levels, denials logged | Agents running in the same process can bypass the library entirely: enforce at a process or network boundary for untrusted code |
| Runaway spend, parallel calls racing the budget | Reservation before execution, settlement after, scope budgets; timeouts and `costUncertain` errors charge the reservation | Cost estimates are yours: a too-low estimate allows a single call to overrun (flagged as `overrun` in the ledger). State is per process: several processes need a shared store (not provided) |
| Approval reused for a different payload | Approval bound to a strict canonical hash of the validated params (async validators awaited, non-JSON values rejected), single use, expiry; handler receives a frozen snapshot of exactly those params | Approver judgement; the UI that shows the request |
| Approval flooding | Approval requests count against the rate limit; `maxPendingApprovals` cap; expiry and pruning | A human still has to read the requests |
| Self-approval, privilege escalation | Only humans approve or administer; requester ≠ approver; nobody changes their own status | Authentication of the human: map your identity provider to principal ids yourself |
| Secrets in audit logs | Key-name and value-pattern redaction before writing | Unknown secret formats; redact domain-specific secrets in your validator |
| Audit tampering | Hash chain + `verify()` detects edits, removals and reordering; `checkpoint()` + `verify({ checkpoints })` also detect truncation and full rewrites up to the checkpoint | Checkpoints only help if stored outside the writer's control; entries after the last checkpoint can still be truncated or rewritten. Entries are not signed |
| Stuck handlers | Deadline + `AbortSignal` | Handlers that ignore the signal keep running in the background |

## Design choices

- **Deny by default.** No implicit permissions, no implicit budgets (a principal without `budgetCents` can only run zero-cost actions).
- **Decisions are data.** Every allow, deny, approval and failure becomes a ledger entry, so audits and dashboards read one source.
- **Small surface.** One class, plain functions, no framework lock-in. Works with any agent framework, gateway or tool protocol.
