// SPDX-License-Identifier: Apache-2.0
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Mandate, MandateError, MemoryStore, JsonlFileStore, verifyChain, redact, costCentsFromLiteLLM, guardTool } from "../src/index.js";

function clock(start = "2026-01-01T00:00:00Z") {
  let t = new Date(start).getTime();
  const now = () => new Date(t);
  now.advance = (ms) => { t += ms; };
  return now;
}
function setup(opts = {}) {
  const now = clock();
  let n = 0;
  const m = new Mandate({ now, idFactory: () => `id-${++n}`, ...opts });
  m.defineAction("search", { level: 0, estimateCents: 1 });
  m.defineAction("llm.chat", { level: 2, estimateCents: (p) => p.maxTokens / 1000 });
  m.defineAction("payment.send", { level: 3, approval: true, estimateCents: 0,
    validate: (p) => { if (!(p?.amount > 0)) throw new Error("amount must be > 0"); return { amount: p.amount, to: String(p.to) }; } });
  m.registerPrincipal({ id: "bot", kind: "agent", level: 2, actions: ["search", "llm.chat"], budgetCents: 10 });
  m.registerPrincipal({ id: "payer", kind: "agent", level: 3, actions: ["payment.send"], budgetCents: 0 });
  m.registerPrincipal({ id: "alice", kind: "human", level: 4, actions: ["*"], canApprove: true, canAdminister: true });
  return { m, now };
}
const ok = (v) => async () => v;
const rejectsCode = (p, code) => assert.rejects(p, (e) => e instanceof MandateError && e.code === code);

test("allowed action runs and charges the reported cost", async () => {
  const { m } = setup();
  const r = await m.execute("bot", "llm.chat", { maxTokens: 2000 }, async () => ({ result: "hi", costCents: 0.5 }));
  assert.deepEqual(r, { status: "completed", result: "hi", costCents: 0.5 });
  assert.deepEqual(m.budget("bot"), { limitCents: 10, spentCents: 0.5, reservedCents: 0, availableCents: 9.5 });
});

test("without costCents the reserved estimate is charged", async () => {
  const { m } = setup();
  const r = await m.execute("bot", "search", { q: "x" }, ok("plain value"));
  assert.equal(r.result, "plain value");
  assert.equal(m.budget("bot").spentCents, 1);
});

test("unknown principal, unknown action and missing permission are denied and logged", async () => {
  const { m } = setup();
  await rejectsCode(m.execute("ghost", "search", {}, ok(1)), "unknown_principal");
  await rejectsCode(m.execute("bot", "nope", {}, ok(1)), "unknown_action");
  await rejectsCode(m.execute("bot", "payment.send", { amount: 1, to: "x" }, ok(1)), "denied");
  assert.equal(m.ledger().filter((e) => e.event === "denied").length, 3);
});

test("level below the action's level is denied", async () => {
  const { m } = setup();
  m.registerPrincipal({ id: "junior", kind: "agent", level: 1, actions: ["llm.chat"], budgetCents: 10 });
  await rejectsCode(m.execute("junior", "llm.chat", { maxTokens: 10 }, ok(1)), "denied");
});

test("budget cannot be exceeded, including by concurrent executions", async () => {
  const { m } = setup();
  let release;
  const gate = new Promise((r) => { release = r; });
  const first = m.execute("bot", "llm.chat", { maxTokens: 8000 }, async () => { await gate; return { result: 1, costCents: 8 }; });
  await rejectsCode(m.execute("bot", "llm.chat", { maxTokens: 4000 }, ok(1)), "budget_exceeded"); // 8 reserved + 4 > 10
  release();
  await first;
  assert.equal(m.budget("bot").availableCents, 2);
});

test("scope budgets are enforced together with the principal budget", async () => {
  const { m } = setup();
  m.defineScope("mission-1", { budgetCents: 1.5 });
  await m.execute("bot", "search", {}, ok(1), { scope: "mission-1" });
  await rejectsCode(m.execute("bot", "search", {}, ok(1), { scope: "mission-1" }), "budget_exceeded");
  assert.equal(m.scopeBudget("mission-1").spentCents, 1);
  await rejectsCode(m.execute("bot", "search", {}, ok(1), { scope: "missing" }), "bad_config");
});

test("handler failure releases the reservation and charges only a reported partial cost", async () => {
  const { m } = setup();
  await rejectsCode(m.execute("bot", "llm.chat", { maxTokens: 5000 }, async () => { throw new Error("upstream 500"); }), "handler_failed");
  assert.deepEqual(m.budget("bot"), { limitCents: 10, spentCents: 0, reservedCents: 0, availableCents: 10 });
  await rejectsCode(m.execute("bot", "llm.chat", { maxTokens: 5000 }, async () => { throw Object.assign(new Error("cut"), { costCents: 0.2 }); }), "handler_failed");
  assert.equal(m.budget("bot").spentCents, 0.2);
});

test("handler timeout aborts the signal and fails the execution", async () => {
  const { m } = setup();
  m.defineAction("slow", { timeoutMs: 30 });
  m.registerPrincipal({ id: "s", kind: "agent", actions: ["slow"] });
  let aborted = false;
  await rejectsCode(m.execute("s", "slow", {}, ({ signal }) => new Promise((res) => signal.addEventListener("abort", () => { aborted = true; res(); }))), "timeout");
  assert.equal(aborted, true);
});

test("invalid params are rejected before any budget is reserved", async () => {
  const { m } = setup();
  m.registerPrincipal({ id: "p2", kind: "agent", level: 3, actions: ["payment.send"] });
  await rejectsCode(m.execute("p2", "payment.send", { amount: -5 }, ok(1)), "invalid_params");
});

test("zod-style schemas with parse() work as validators", async () => {
  const { m } = setup();
  m.defineAction("typed", { validate: { parse: (p) => { if (typeof p?.n !== "number") throw new Error("n must be a number"); return { n: p.n }; } } });
  m.registerPrincipal({ id: "t", kind: "agent", actions: ["typed"] });
  assert.equal((await m.execute("t", "typed", { n: 2, extra: "dropped" }, ({ params }) => params)).result.extra, undefined);
  await rejectsCode(m.execute("t", "typed", { n: "2" }, ok(1)), "invalid_params");
});

test("approval flow: request, human approval bound to the exact params, single use", async () => {
  const { m } = setup();
  const req = await m.execute("payer", "payment.send", { amount: 50, to: "acme" }, ok("never"));
  assert.equal(req.status, "pending_approval");
  await rejectsCode(m.execute("payer", "payment.send", { amount: 50, to: "acme" }, ok("x"), { approvalId: req.approvalId }), "approval_invalid"); // still pending
  m.approve("alice", req.approvalId, "ok for acme");
  await rejectsCode(m.execute("payer", "payment.send", { amount: 500, to: "acme" }, ok("x"), { approvalId: req.approvalId }), "approval_invalid"); // params changed
  const done = await m.execute("payer", "payment.send", { amount: 50, to: "acme" }, ok("paid"), { approvalId: req.approvalId });
  assert.equal(done.result, "paid");
  await rejectsCode(m.execute("payer", "payment.send", { amount: 50, to: "acme" }, ok("again"), { approvalId: req.approvalId }), "approval_invalid"); // reused
});

test("only active human approvers decide, never the requester; rejected and expired approvals cannot run", async () => {
  const { m, now } = setup();
  m.registerPrincipal({ id: "bob", kind: "human", level: 4, actions: ["*"], canApprove: false });
  const a = await m.execute("payer", "payment.send", { amount: 1, to: "x" }, ok(1));
  assert.throws(() => m.approve("payer", a.approvalId), (e) => e.code === "denied");
  assert.throws(() => m.approve("bob", a.approvalId), (e) => e.code === "denied");
  m.reject("alice", a.approvalId, "no");
  await rejectsCode(m.execute("payer", "payment.send", { amount: 1, to: "x" }, ok(1), { approvalId: a.approvalId }), "approval_invalid");
  const b = await m.execute("payer", "payment.send", { amount: 2, to: "x" }, ok(1));
  now.advance(3_600_001);
  assert.throws(() => m.approve("alice", b.approvalId), (e) => e.code === "approval_invalid");
});

test("a human approver cannot approve their own request", async () => {
  const { m } = setup();
  const a = await m.execute("alice", "payment.send", { amount: 3, to: "y" }, ok(1));
  assert.throws(() => m.approve("alice", a.approvalId), (e) => e.code === "denied");
});

test("approval is not consumed when the budget check fails", async () => {
  const { m } = setup();
  m.defineAction("paid.op", { level: 0, approval: true, estimateCents: 5 });
  m.registerPrincipal({ id: "poor", kind: "agent", actions: ["paid.op"], budgetCents: 1 });
  const a = await m.execute("poor", "paid.op", {}, ok(1));
  m.approve("alice", a.approvalId);
  await rejectsCode(m.execute("poor", "paid.op", {}, ok(1), { approvalId: a.approvalId }), "budget_exceeded");
  assert.equal(m.approvals({ status: "approved" })[0].consumed, false);
});

test("rate limit per principal uses a sliding window", async () => {
  const { m, now } = setup();
  m.registerPrincipal({ id: "r", kind: "agent", actions: ["search"], budgetCents: 100, rateLimit: { max: 2, perMs: 1000 } });
  await m.execute("r", "search", {}, ok(1));
  await m.execute("r", "search", {}, ok(1));
  await rejectsCode(m.execute("r", "search", {}, ok(1)), "rate_limited");
  now.advance(1001);
  await m.execute("r", "search", {}, ok(1));
});

test("kill switch stops agents, only human administrators toggle it", async () => {
  const { m } = setup();
  assert.throws(() => m.setKillSwitch("bot", true), (e) => e.code === "denied");
  m.setKillSwitch("alice", true, "incident 42");
  await rejectsCode(m.execute("bot", "search", {}, ok(1)), "kill_switch");
  m.setKillSwitch("alice", false);
  await m.execute("bot", "search", {}, ok(1));
});

test("suspended principals cannot act; nobody changes their own status", async () => {
  const { m } = setup();
  m.setStatus("alice", "bot", "suspended");
  await rejectsCode(m.execute("bot", "search", {}, ok(1)), "denied");
  assert.throws(() => m.setStatus("alice", "alice", "suspended"), (e) => e.code === "denied");
  assert.throws(() => m.setStatus("bot", "bot", "active"), (e) => e.code === "denied");
});

test("configuration guards: no privileges for non-humans, no duplicates, valid numbers", () => {
  const { m } = setup();
  assert.throws(() => m.registerPrincipal({ id: "x", kind: "agent", canApprove: true }), (e) => e.code === "bad_config");
  assert.throws(() => m.registerPrincipal({ id: "y", kind: "agent", actions: ["*"] }), (e) => e.code === "bad_config");
  assert.throws(() => m.registerPrincipal({ id: "bot", kind: "agent" }), (e) => e.code === "conflict");
  assert.throws(() => m.registerPrincipal({ id: "z", kind: "robot" }), (e) => e.code === "bad_config");
  assert.throws(() => m.defineAction("bad name!"), (e) => e.code === "bad_config");
  assert.throws(() => m.defineAction("neg", { estimateCents: -1 }), (e) => e.code === "bad_config");
});

test("ledger is hash-chained, verifiable and detects tampering", async () => {
  const store = new MemoryStore();
  const { m } = setup({ store });
  await m.execute("bot", "search", { q: "a" }, ok(1));
  assert.deepEqual(m.verify(), { ok: true, count: m.ledger().length });
  store._unsafeEntries()[3].detail = { forged: true };
  const v = m.verify();
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 4);
});

test("secrets never reach the ledger", async () => {
  const { m } = setup();
  const key = ["sk", "live", "0123456789abcdefghij"].join("-"); // built at runtime so secret scanners do not flag a fake key
  await m.execute("bot", "search", { q: `use ${key}`, api_key: key, nested: { Authorization: "Bearer abcdefghijklmnop" } }, ok(1));
  const dump = JSON.stringify(m.ledger());
  assert.equal(dump.includes(key), false);
  assert.equal(dump.includes("abcdefghijklmnop"), false);
  assert.match(dump, /\[REDACTED\]/);
  const fakeAwsId = "AKIA" + "ABCDEFGHIJKLMNOP"; // fake, assembled at runtime
  assert.deepEqual(redact({ ["pass" + "word"]: "x", note: fakeAwsId }), { ["pass" + "word"]: "[REDACTED]", note: "[REDACTED]" });
});

test("JSONL file store persists an append-only, verifiable ledger", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mandate-"));
  const file = path.join(dir, "audit.jsonl");
  const store = new JsonlFileStore(file);
  const { m } = setup({ store });
  await m.execute("bot", "search", {}, ok(1));
  store.close();
  const reopened = new JsonlFileStore(file);
  assert.deepEqual(verifyChain(reopened.all()), { ok: true, count: reopened.all().length });
  if (process.platform !== "win32") assert.equal((fs.statSync(file).mode & 0o777).toString(8), "600");
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("LiteLLM cost header is converted from USD to cents", () => {
  assert.equal(costCentsFromLiteLLM(new Headers({ "x-litellm-response-cost": "0.000123" })), 0.0123);
  assert.equal(costCentsFromLiteLLM({ "x-litellm-response-cost": "abc" }), undefined);
  assert.equal(costCentsFromLiteLLM({}), undefined);
});

test("guardTool wraps an MCP tool handler and maps denials to tool errors", async () => {
  const { m } = setup();
  const tool = guardTool(m, { action: "search", principal: (extra) => extra.agent }, async (args) => ({ content: [{ type: "text", text: `found ${args.q}` }] }));
  assert.deepEqual(await tool({ q: "x" }, { agent: "bot" }), { content: [{ type: "text", text: "found x" }] });
  const denied = await tool({ q: "x" }, { agent: "payer" });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /^denied:/);
  const pay = guardTool(m, { action: "payment.send", principal: "payer" }, async () => ({ content: [] }));
  assert.match((await pay({ amount: 1, to: "z" })).content[0].text, /Approval required/);
});
