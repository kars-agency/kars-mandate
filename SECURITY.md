# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.1 | Yes |
| 0.1.0 | No — upgrade to 0.1.1 (approval binding, hashing and cost-accounting fixes) |

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report privately through GitHub: *Security* tab → *Report a vulnerability* (private vulnerability reporting).
Include the affected version, a minimal reproduction and the impact you expect.

We aim to acknowledge reports within 5 working days and to agree a disclosure date with you.
We are a small team: we will tell you honestly if a fix needs more time.

## Scope

In scope: any way to execute an action without a valid mandate, bypass a budget, reuse or forge an approval,
escalate privileges, get secrets written to the ledger, or alter the ledger without `verify()` detecting it.

Out of scope: the limitations listed in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#threat-model-v01)
(for example code in the same process calling tools directly, or a full-chain rewrite by someone who controls the ledger file).

## Supply chain

The library has no runtime dependencies. CI runs on every pull request; releases are tagged from `main` only.
