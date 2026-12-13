# Roadmap

Plans, not promises. Priorities follow real use and feedback.

## 0.2 — Durable state
- Persist principals, budgets, scopes and approvals (SQLite via `node:sqlite`), not only the ledger.
- Rebuild state from the ledger on startup and refuse to start if `verify()` fails.
- Budget periods (daily, monthly) with automatic reset.

## 0.3 — Integrations
- Ready-made adapters for the official MCP TypeScript SDK and for OpenAI-compatible gateways (LiteLLM, Bedrock, OpenAI).
- HTTP sidecar mode: run Mandate as a small local service so agents written in Python or other languages can use it.
- Python client for the sidecar.

## 0.4 — Operations
- Ledger anchoring: periodic export of the latest hash to external storage with retention lock.
- Approval notifications through webhooks (email, chat).
- Prometheus-style metrics: denials, spend per principal and scope, approval latency.

## 0.5 — Evaluation
- Benchmark suite of adversarial scenarios (prompt-injected tool calls, approval replay, budget racing) run against multiple models, published with results.

## 1.0
- Stable API, ledger format version 1, migration guide.
