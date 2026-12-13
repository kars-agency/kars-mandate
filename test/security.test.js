// SPDX-License-Identifier: Apache-2.0
// Regression tests for the issues found in the internal review of v0.1.0 (F1–F6) plus concurrency, replay,
// budget, timeout, canonicalization, audit-integrity and compatibility checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Mandate, MandateError, verifyChain } from "../src/index.js";
import { canonical, chainEntry, GENESIS, hashOf } from "../src/ledger.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup({ budgetCents = 10, rateLimit, maxPendingApprovals, mandate = {} } = {}) {
  let n = 0;
  const m = new Mandate({ idFactory: () => `id-${++n}`, ...mandate });
  m.registerPrincipal({ id: "agent", kind: "agent", level: 2, actions: ["send", "pay", "llm"], budgetCents, rateLimit, maxPendingApprovals });
  m.registerPrincipal({ id: "human", kind: "human", level: 4, actions: ["*"], canApprove: true, canAdminister: true });
  return m;
}
const code = (c) => (e) => e instanceof MandateError && e.code === c;

// ---------- F1: async validators ----------
test("F1: an async validator is awaited and the approval stays bound to the validated params", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, approval: true, validate: async (p) => { await sleep(1); return { to: String(p.to) }; } });
  const r = await m.execute("agent", "send", { to: "a@x.it" }, async () => "sent");
  m.approve("human", r.approvalId);
  await assert.rejects(m.execute("agent", "send", { to: "attacker@evil.com" }, async () => "sent", { approvalId: r.approvalId }), code("approval_invalid"));
  const ok = await m.execute("agent", "send", { to: "a@x.it" }, async ({ params }) => params.to, { approvalId: r.approvalId });
  assert.equal(ok.result, "a@x.it");
});

test("F1: a zod-like schema with an async parse is awaited too", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, validate: { parse: async (p) => ({ to: p.to.toLowerCase() }) } });
  const r = await m.execute("agent", "send", { to: "A@X.IT" }, async ({ params }) => params.to);
  assert.equal(r.result, "a@x.it");
});

test("F1: a rejecting async validator denies the call", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, validate: async () => { throw new Error("bad"); } });
  await assert.rejects(m.execute("agent", "send", {}, async () => 1), code("invalid_params"));
});

test("F1: the kill switch set while a validator is pending still stops the call", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, validate: async (p) => { await sleep(5); return p; } });
  const run = m.execute("agent", "send", { a: 1 }, async () => "ran");
  m.setKillSwitch("human", true, "stop");
  await assert.rejects(run, code("kill_switch"));
});

// ---------- F2: canonicalization ----------
test("F2: unsupported types are rejected instead of collapsing to {}", async () => {
  const m = setup();
  m.defineAction("send", { level: 2 });
  for (const bad of [{ when: new Date() }, { s: new Set([1]) }, { m: new Map() }, { n: 1n }, { f: () => 1 }, { x: NaN }, { x: Infinity }]) {
    await assert.rejects(m.execute("agent", "send", bad, async () => 1), code("invalid_params"));
  }
  const cyclic = {}; cyclic.self = cyclic;
  await assert.rejects(m.execute("agent", "send", cyclic, async () => 1), code("invalid_params"));
});

test("F2: canonical form is deterministic and type-exact", () => {
  assert.equal(canonical({ b: 1, a: { d: [1, 2], c: "x" } }), canonical({ a: { c: "x", d: [1, 2] }, b: 1 }));
  assert.notEqual(hashOf({ a: 1 }), hashOf({ a: "1" }));
  assert.notEqual(hashOf([1, 2]), hashOf([2, 1]));
  assert.equal(canonical({ a: undefined, b: -0 }), '{"b":0}');
  assert.equal(canonical(Object.assign(Object.create(null), { a: 1 })), '{"a":1}');
  const shared = { k: 1 };
  assert.equal(canonical({ x: shared, y: shared }), '{"x":{"k":1},"y":{"k":1}}'); // shared, not circular
  assert.throws(() => canonical({ [Symbol("s")]: 1 }), TypeError);
});

test("F2: a validator can turn a Date into a supported value", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, validate: (p) => ({ when: p.when.toISOString() }) });
  const r = await m.execute("agent", "send", { when: new Date("2026-01-01T00:00:00Z") }, async ({ params }) => params.when);
  assert.equal(r.result, "2026-01-01T00:00:00.000Z");
});

// ---------- F3: approval request limits ----------
test("F3: pending approval requests are capped per principal", async () => {
  const m = setup({ maxPendingApprovals: 3 });
  m.defineAction("send", { level: 2, approval: true });
  for (let i = 0; i < 3; i++) await m.execute("agent", "send", { i }, async () => 0);
  await assert.rejects(m.execute("agent", "send", { i: 99 }, async () => 0), code("rate_limited"));
  assert.equal(m.approvals({ status: "pending" }).length, 3);
});

test("F3: approval requests count against the rate limit", async () => {
  const m = setup({ rateLimit: { max: 2, perMs: 60_000 } });
  m.defineAction("send", { level: 2, approval: true });
  await m.execute("agent", "send", { i: 1 }, async () => 0);
  await m.execute("agent", "send", { i: 2 }, async () => 0);
  await assert.rejects(m.execute("agent", "send", { i: 3 }, async () => 0), code("rate_limited"));
});

test("F3: expired requests free their slot and old approvals are pruned", async () => {
  let t = Date.parse("2026-01-01T00:00:00Z");
  const now = () => new Date(t);
  const m = setup({ maxPendingApprovals: 1, mandate: { now, approvalTtlMs: 1000 } });
  m.defineAction("send", { level: 2, approval: true });
  await m.execute("agent", "send", { i: 1 }, async () => 0);
  await assert.rejects(m.execute("agent", "send", { i: 2 }, async () => 0), code("rate_limited"));
  t += 1500; // first request expired
  await m.execute("agent", "send", { i: 3 }, async () => 0);
  t += 5000; // both earlier requests expired more than one TTL ago: pruned
  await m.execute("agent", "send", { i: 4 }, async () => 0);
  assert.deepEqual(m.approvals().map((a) => a.status), ["pending"]);
});

// ---------- F4: uncertain cost ----------
test("F4: a timeout charges the full reservation by default", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2, estimateCents: 5, timeoutMs: 20 });
  await assert.rejects(m.execute("agent", "llm", {}, () => sleep(200).then(() => ({ result: 1, costCents: 5 }))), code("timeout"));
  assert.deepEqual(m.budget("agent"), { limitCents: 10, spentCents: 5, reservedCents: 0, availableCents: 5 });
  const failed = m.ledger().findLast((e) => e.event === "execution.failed");
  assert.equal(failed.detail.costUncertain, true);
});

test("F4: an error marked costUncertain is charged; a plain error and uncertainCost 'zero' are not", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2, estimateCents: 3 });
  m.defineAction("pay", { level: 2, estimateCents: 3, uncertainCost: "zero", timeoutMs: 10 });
  await assert.rejects(m.execute("agent", "llm", {}, async () => { throw Object.assign(new Error("network"), { costUncertain: true }); }));
  assert.equal(m.budget("agent").spentCents, 3);
  await assert.rejects(m.execute("agent", "llm", {}, async () => { throw new Error("4xx rejected"); }));
  assert.equal(m.budget("agent").spentCents, 3);
  await assert.rejects(m.execute("agent", "pay", {}, () => sleep(50)), code("timeout"));
  assert.equal(m.budget("agent").spentCents, 3);
  await assert.rejects(m.execute("agent", "llm", {}, async () => { throw Object.assign(new Error("billed"), { costCents: 1.5 }); }));
  assert.equal(m.budget("agent").spentCents, 4.5);
});

test("F4: invalid uncertainCost is rejected at definition time", () => {
  assert.throws(() => setup().defineAction("x", { uncertainCost: "half" }), code("bad_config"));
});

// ---------- F5: audit integrity ----------
test("F5: checkpoints detect a truncated tail and a fully rewritten ledger", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2 });
  for (let i = 0; i < 4; i++) await m.execute("agent", "llm", { i }, async () => i);
  const cp = m.checkpoint("human", "nightly");
  await m.execute("agent", "llm", { i: 9 }, async () => 9);
  const all = m.ledger();
  assert.deepEqual(m.verify({ checkpoints: [cp] }), { ok: true, count: all.length, checkpoints: 1 });

  const truncated = all.slice(0, cp.seq - 1);
  assert.equal(verifyChain(truncated).ok, true); // the chain alone cannot see it
  assert.equal(verifyChain(truncated, { checkpoints: [cp] }).reason, "ledger shorter than checkpoint (truncated)");

  let prev = GENESIS;
  const rewritten = all.map((e, i) => { const { hash, seq, prev_hash, ...f } = e; const n = chainEntry(prev, i + 1, { ...f, actor: "forged" }); prev = n.hash; return n; });
  assert.equal(verifyChain(rewritten).ok, true); // the chain alone cannot see it
  assert.equal(verifyChain(rewritten, { checkpoints: [cp] }).reason, "checkpoint mismatch (rewritten)");
});

test("F5: only an active human administrator can record a checkpoint", async () => {
  const m = setup();
  assert.throws(() => m.checkpoint("agent"), code("denied"));
});

test("audit: edits, removals and reordering are detected without checkpoints", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2 });
  for (let i = 0; i < 3; i++) await m.execute("agent", "llm", { i }, async () => i);
  const all = m.ledger();
  const edited = structuredClone(all); edited[2].actor = "x";
  assert.equal(verifyChain(edited).reason, "hash mismatch");
  assert.equal(verifyChain([...all.slice(0, 2), ...all.slice(3)]).reason, "sequence gap");
  assert.equal(verifyChain([all[1], all[0], ...all.slice(2)]).ok, false);
});

// ---------- F6: immutable snapshot ----------
test("F6: the handler gets a frozen snapshot, unaffected by later caller mutations", async () => {
  const m = setup();
  m.defineAction("pay", { level: 2, approval: true });
  const p = { amount: 10, meta: { note: "x" } };
  const r = await m.execute("agent", "pay", p, async () => 0);
  m.approve("human", r.approvalId);
  let seen, frozen;
  const run = m.execute("agent", "pay", p, async ({ params }) => { await sleep(10); seen = params.amount; frozen = Object.isFrozen(params) && Object.isFrozen(params.meta); return 0; }, { approvalId: r.approvalId });
  p.amount = 9999; p.meta.note = "changed";
  await run;
  assert.equal(seen, 10);
  assert.equal(frozen, true);
});

test("F6: a handler cannot mutate the params it received", async () => {
  const m = setup();
  m.defineAction("send", { level: 2 });
  await assert.rejects(m.execute("agent", "send", { a: 1 }, async ({ params }) => { params.a = 2; }), code("handler_failed"));
});

// ---------- concurrency, replay, budget ----------
test("concurrency: 200 parallel calls never overspend a 10-cent budget", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2, estimateCents: 1 });
  const out = await Promise.allSettled(Array.from({ length: 200 }, () => m.execute("agent", "llm", {}, async () => { await sleep(2); return 1; })));
  assert.equal(out.filter((x) => x.status === "fulfilled").length, 10);
  assert.equal(m.budget("agent").spentCents, 10);
  assert.equal(m.budget("agent").reservedCents, 0);
});

test("concurrency: async validators do not let parallel calls overspend", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2, estimateCents: 1, validate: async (p) => { await sleep(Math.random() * 3); return p; } });
  const out = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => m.execute("agent", "llm", { i }, async () => 1)));
  assert.equal(out.filter((x) => x.status === "fulfilled").length, 10);
});

test("replay: one approval runs exactly once, even with 50 parallel attempts and async validation", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, approval: true, validate: async (p) => { await sleep(Math.random() * 3); return p; } });
  const r = await m.execute("agent", "send", { to: "a@x.it" }, async () => 0);
  m.approve("human", r.approvalId);
  const out = await Promise.allSettled(Array.from({ length: 50 }, () => m.execute("agent", "send", { to: "a@x.it" }, async () => 0, { approvalId: r.approvalId })));
  assert.equal(out.filter((x) => x.status === "fulfilled").length, 1);
  await assert.rejects(m.execute("agent", "send", { to: "a@x.it" }, async () => 0, { approvalId: r.approvalId }), code("approval_invalid"));
});

test("approvals: requester cannot approve, other principal cannot use it, expired cannot run", async () => {
  let t = Date.parse("2026-01-01T00:00:00Z");
  const m = setup({ mandate: { now: () => new Date(t), approvalTtlMs: 1000 } });
  m.registerPrincipal({ id: "other", kind: "agent", level: 2, actions: ["send"] });
  m.defineAction("send", { level: 2, approval: true });
  const r = await m.execute("agent", "send", { a: 1 }, async () => 0);
  assert.throws(() => m.approve("agent", r.approvalId), code("denied"));
  m.approve("human", r.approvalId);
  await assert.rejects(m.execute("other", "send", { a: 1 }, async () => 0, { approvalId: r.approvalId }), code("approval_invalid"));
  t += 2000;
  await assert.rejects(m.execute("agent", "send", { a: 1 }, async () => 0, { approvalId: r.approvalId }), code("approval_invalid"));
});

test("budget: exhaustion is exact and a scope budget is enforced alongside the principal budget", async () => {
  const m = setup({ budgetCents: 100 });
  m.defineScope("mission", { budgetCents: 3 });
  m.defineAction("llm", { level: 2, estimateCents: 1 });
  for (let i = 0; i < 3; i++) await m.execute("agent", "llm", {}, async () => 1, { scope: "mission" });
  await assert.rejects(m.execute("agent", "llm", {}, async () => 1, { scope: "mission" }), code("budget_exceeded"));
  assert.equal(m.scopeBudget("mission").spentCents, 3);
});

test("estimate: a throwing estimator is denied and logged", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2, estimateCents: () => { throw new Error("boom"); } });
  await assert.rejects(m.execute("agent", "llm", {}, async () => 1), code("bad_config"));
  assert.equal(m.ledger().at(-1).event, "denied");
});

// ---------- compatibility ----------
test("compatibility: results with non-JSON values still complete (result hash is null)", async () => {
  const m = setup();
  m.defineAction("llm", { level: 2 });
  const r = await m.execute("agent", "llm", {}, async () => ({ when: new Date(0), big: 1n }));
  assert.equal(r.status, "completed");
  assert.equal(m.ledger().at(-1).detail.resultHash, null);
  assert.equal(m.verify().ok, true);
});

test("compatibility: verify() without checkpoints keeps the v0.1.0 shape", async () => {
  const m = setup();
  assert.deepEqual(Object.keys(m.verify()).sort(), ["count", "ok"]);
});

test("F1/F6: caller mutations during an async validation do not reach the validator, the hash or the handler", async () => {
  const m = setup();
  m.defineAction("pay", { level: 2, approval: true, validate: async (p) => {
    if (!(p.amount > 0 && p.amount <= 100)) throw new Error("amount out of range");
    await sleep(10); // the caller mutates the object here
    return p;
  } });
  const p = { amount: 50 };
  const req = m.execute("agent", "pay", p, async () => 0);
  p.amount = 9999;
  const r = await req;
  assert.equal(m.approvals()[0].paramsHash, hashOf({ amount: 50 }));
  m.approve("human", r.approvalId);
  const q = { amount: 50 };
  let seen;
  const run = m.execute("agent", "pay", q, async ({ params }) => { seen = params.amount; return 0; }, { approvalId: r.approvalId });
  q.amount = 9999;
  await run;
  assert.equal(seen, 50);
});

test("F1: params that cannot be copied (functions) are denied before validation", async () => {
  const m = setup();
  m.defineAction("send", { level: 2, validate: (p) => ({ ok: true }) });
  await assert.rejects(m.execute("agent", "send", { cb: () => 1 }, async () => 1), code("invalid_params"));
});
