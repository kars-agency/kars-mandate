# KARS Mandate

**Permissions, budgets, human approvals and a tamper-evident audit trail for every action an AI agent takes.**

AI agents now call tools, spend money on model tokens, send emails and change files. Most stacks answer *what did the agent do?* after the fact (tracing, observability). KARS Mandate answers a different question **before** the action runs: *does this agent hold a mandate for this exact action, at this cost, right now?*

It is a small, dependency-free Node.js library you put between your agent and its tools.

```
agent ──► mandate.execute(principal, action, params, handler)
              │ kill switch · status · permission · level
              │ params validation
              │ human approval bound to the exact params (when required)
              │ rate limit
              │ budget reservation (principal + mission/customer scope)
              ▼
           handler runs (with timeout and AbortSignal)
              │
              ▼
           real cost settled · hash-chained audit entry
```

## Why

- **Agents overspend.** Token-priced models make every call a cost. Mandate reserves a worst-case estimate before a call and settles the real cost after, so concurrent calls cannot overshoot a budget.
- **Some actions need a human.** Approvals are bound to the *hash of the exact parameters*, are single-use, expire, and can never be approved by the requester.
- **Audit logs get edited.** Every decision — including denials — is appended to a SHA-256 hash chain. `verify()` tells you if any entry was changed or removed.
- **Secrets leak into logs.** API keys, bearer tokens and secret-named fields are redacted before anything is written.
- **MCP servers ship without authorization.** `guardTool()` wraps an MCP tool callback so every call goes through the same policy.

## Install

Requires Node.js 22 or newer. No runtime dependencies.

```bash
npm install kars-mandate   # not yet published — see "Status" below
```

## Quick start

```js
import { Mandate } from "kars-mandate";

const m = new Mandate();

m.defineAction("llm.chat", { level: 2, estimateCents: (p) => p.max_tokens / 1000 * 0.5 });
m.defineAction("email.send", { level: 2, approval: true });

m.registerPrincipal({ id: "sales-agent", kind: "agent", level: 2, actions: ["llm.chat", "email.send"], budgetCents: 50 });
m.registerPrincipal({ id: "maria", kind: "human", level: 4, actions: ["*"], canApprove: true, canAdminister: true });

// Budget-checked model call; charge the real cost if your gateway reports it
const r = await m.execute("sales-agent", "llm.chat", { max_tokens: 800 }, async ({ params, signal }) => {
  const res = await callYourModel(params, { signal });
  return { result: res.text, costCents: res.costCents };
});

// Approval-gated action
const draft = { to: "owner@example.com", subject: "Hello" };
const pending = await m.execute("sales-agent", "email.send", draft, sendEmail); // → { status: "pending_approval", approvalId }
m.approve("maria", pending.approvalId);
await m.execute("sales-agent", "email.send", draft, sendEmail, { approvalId: pending.approvalId });

m.verify(); // → { ok: true, count: … }
```

More in [`examples/`](examples): basic approvals, LLM spend with a mission budget, and MCP tool guarding. Run them with `npm run examples`.

## Concepts

| Concept | What it is |
|---|---|
| **Principal** | An `agent`, `service` or `human`, with a level (0–4), an explicit list of allowed actions, a budget and an optional rate limit. Only humans can approve, administer or hold the `*` wildcard. |
| **Action** | A named capability with a minimum level, an optional validator (any function or a zod-style `{ parse }`), a cost estimate, an optional approval requirement and a timeout. |
| **Scope** | A shared budget, for example a mission or a customer, that executions can draw on in addition to the principal's own budget. |
| **Approval** | A request created when an approval-gated action is attempted. Bound to principal, action, scope and parameter hash. Single use, expires (1 hour by default). |
| **Ledger** | Append-only, hash-chained record of every definition, decision, execution, failure and approval. Pluggable store: in-memory or JSON Lines file (fsync on each append). |
| **Kill switch** | Stops all non-human executions immediately. Only an active human administrator can toggle it. |

Order of checks in `execute()`: kill switch → principal status → permission and level → params → approval → rate limit → budget. Every denial is logged with its reason.

## Integrations

- **LiteLLM and other OpenAI-compatible gateways** — `costCentsFromLiteLLM(headers)` reads `x-litellm-response-cost` so you charge what the call really cost.
- **Model Context Protocol** — `guardTool(mandate, { action, principal }, handler)` returns a callback you can register as an MCP tool. Denials and pending approvals come back as `isError` tool results.
- **Validation** — pass any function, or a schema object with `parse()` (zod, valibot adapters, etc.).

## Status

`v0.1.1` — security fixes over the first public version (see [CHANGELOG](CHANGELOG.md)); reviewed internally, **not independently audited**. The design comes from the internal governance layer KARS Agency built for its own agents (missions, budgets and approvals in front of an LLM gateway and an MCP knowledge server); this package is a fresh, standalone implementation of that design. The API may still change before `1.0`. Principal, budget and approval **state lives in memory** in this version; only the ledger is persisted, and one Mandate instance per process is assumed (no shared state across processes). The library is in-process: it protects tools only if agents cannot reach them without going through it. Ledger tamper detection beyond partial edits needs checkpoints stored outside the ledger. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#threat-model-v01) and the [roadmap](ROADMAP.md).

## Documentation

- [Architecture and threat model](docs/ARCHITECTURE.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md) · [Agents working on this repo](AGENTS.md)
- [Changelog](CHANGELOG.md)

## License

[Apache License 2.0](LICENSE). Copyright © 2026 KARS Agency.
