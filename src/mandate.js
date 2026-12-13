// SPDX-License-Identifier: Apache-2.0
// Mandate: every action an AI agent takes needs a mandate — permission, budget, approval when required — and leaves an audit trail.
import { randomUUID } from "node:crypto";
import { MandateError } from "./errors.js";
import { GENESIS, chainEntry, hashOf, redact, snapshot, verifyChain } from "./ledger.js";
import { MemoryStore } from "./stores.js";

const KINDS = new Set(["agent", "service", "human"]);
const round = (n) => Math.round(n * 1e6) / 1e6; // budgets are in cents; keep 6 decimals, avoid float drift
const isNonNegative = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;

/**
 * @typedef {object} ActionDefinition
 * @property {number} [level=0]           minimum principal level (0..4)
 * @property {boolean} [approval=false]   a human approver must approve each execution (bound to the exact params)
 * @property {number | ((params: any) => number)} [estimateCents=0]  cost reserved before the handler runs
 * @property {((params: any) => any) | { parse: (params: any) => any }} [validate]  returns the clean params or throws (zod schemas work)
 * @property {number} [timeoutMs]         handler deadline; defaults to the Mandate default
 * @property {"estimate"|"zero"} [uncertainCost="estimate"]  what to charge when the real cost is unknown (timeout, or an error marked costUncertain)
 * @property {string} [description]
 */

/**
 * @typedef {object} PrincipalDefinition
 * @property {string} id
 * @property {"agent"|"service"|"human"} kind
 * @property {number} [level=0]
 * @property {string[]} [actions=[]]      action names this principal may execute ("*" = all, humans only)
 * @property {number} [budgetCents=0]     spending limit for this principal
 * @property {{ max: number, perMs: number }} [rateLimit]   applies to executions and to approval requests
 * @property {number} [maxPendingApprovals=20]  open approval requests allowed at once
 * @property {boolean} [canApprove=false] humans only
 * @property {boolean} [canAdminister=false] humans only: suspend/activate principals, kill switch
 */

export class Mandate {
  #store; #now; #id; #timeoutMs; #approvalTtlMs; #maxPending;
  #actions = new Map();
  #principals = new Map();
  #scopes = new Map();
  #approvals = new Map();
  #calls = new Map();
  #kill = { on: false, by: null, reason: null };

  /**
   * @param {object} [opts]
   * @param {{ append(e: object): void, all(): object[], last(): object | null }} [opts.store]
   * @param {() => Date} [opts.now]
   * @param {() => string} [opts.idFactory]
   * @param {number} [opts.defaultTimeoutMs=60000]
   * @param {number} [opts.approvalTtlMs=3600000]
   * @param {number} [opts.maxPendingApprovals=20]  default per-principal cap on open approval requests
   */
  constructor({ store = new MemoryStore(), now = () => new Date(), idFactory = randomUUID, defaultTimeoutMs = 60_000, approvalTtlMs = 3_600_000, maxPendingApprovals = 20 } = {}) {
    this.#store = store; this.#now = now; this.#id = idFactory;
    this.#timeoutMs = defaultTimeoutMs; this.#approvalTtlMs = approvalTtlMs; this.#maxPending = maxPendingApprovals;
  }

  // ---------- configuration ----------

  /** @param {string} name @param {ActionDefinition} def */
  defineAction(name, def = {}) {
    if (!/^[a-z][a-z0-9_.:-]{0,79}$/i.test(name)) throw new MandateError("bad_config", `Invalid action name: ${name}`);
    const level = def.level ?? 0;
    if (!Number.isInteger(level) || level < 0 || level > 4) throw new MandateError("bad_config", `Action ${name}: level must be 0..4`);
    if (typeof def.estimateCents !== "function" && !isNonNegative(def.estimateCents ?? 0)) throw new MandateError("bad_config", `Action ${name}: estimateCents must be >= 0`);
    const uncertainCost = def.uncertainCost ?? "estimate";
    if (!["estimate", "zero"].includes(uncertainCost)) throw new MandateError("bad_config", `Action ${name}: uncertainCost must be estimate or zero`);
    this.#actions.set(name, Object.freeze({ level, approval: !!def.approval, estimateCents: def.estimateCents ?? 0, uncertainCost,
      validate: def.validate, timeoutMs: def.timeoutMs ?? this.#timeoutMs, description: def.description ?? "" }));
    this.#log("system", "action.defined", { action: name, detail: { level, approval: !!def.approval } });
    return this;
  }

  /** @param {PrincipalDefinition} def */
  registerPrincipal(def) {
    const { id, kind, level = 0, actions = [], budgetCents = 0, rateLimit, canApprove = false, canAdminister = false, maxPendingApprovals = this.#maxPending } = def ?? {};
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_.@:-]{0,79}$/i.test(id)) throw new MandateError("bad_config", `Invalid principal id: ${id}`);
    if (this.#principals.has(id)) throw new MandateError("conflict", `Principal ${id} already registered`);
    if (!KINDS.has(kind)) throw new MandateError("bad_config", `Principal ${id}: kind must be agent, service or human`);
    if (kind !== "human" && (canApprove || canAdminister)) throw new MandateError("bad_config", `Principal ${id}: only humans can approve or administer`);
    if (kind !== "human" && actions.includes("*")) throw new MandateError("bad_config", `Principal ${id}: only humans can hold the "*" wildcard`);
    if (!Number.isInteger(level) || level < 0 || level > 4) throw new MandateError("bad_config", `Principal ${id}: level must be 0..4`);
    if (!isNonNegative(budgetCents)) throw new MandateError("bad_config", `Principal ${id}: budgetCents must be >= 0`);
    if (rateLimit && !(Number.isInteger(rateLimit.max) && rateLimit.max > 0 && rateLimit.perMs > 0)) throw new MandateError("bad_config", `Principal ${id}: invalid rateLimit`);
    if (!Number.isInteger(maxPendingApprovals) || maxPendingApprovals < 0) throw new MandateError("bad_config", `Principal ${id}: maxPendingApprovals must be an integer >= 0`);
    this.#principals.set(id, { id, kind, level, actions: [...actions], status: "active", rateLimit: rateLimit ?? null,
      canApprove, canAdminister, maxPendingApprovals, budget: { limit: budgetCents, spent: 0, reserved: 0 } });
    this.#log("system", "principal.registered", { target: id, detail: { kind, level, actions, budgetCents, canApprove, canAdminister } });
    return this;
  }

  /** A shared budget (for example a mission or a customer). Executions can draw on it with `{ scope }`. */
  defineScope(id, { budgetCents }) {
    if (!isNonNegative(budgetCents)) throw new MandateError("bad_config", `Scope ${id}: budgetCents must be >= 0`);
    if (this.#scopes.has(id)) throw new MandateError("conflict", `Scope ${id} already defined`);
    this.#scopes.set(id, { limit: budgetCents, spent: 0, reserved: 0 });
    this.#log("system", "scope.defined", { target: id, detail: { budgetCents } });
    return this;
  }

  // ---------- human administration ----------

  setStatus(actorId, principalId, status) {
    const actor = this.#admin(actorId, "principal.status", principalId);
    if (!["active", "suspended"].includes(status)) throw new MandateError("bad_config", "status must be active or suspended");
    if (actor.id === principalId) throw this.#deny(actorId, "principal.status", principalId, "Nobody changes their own status");
    this.#principal(principalId).status = status;
    this.#log(actorId, "principal.status", { target: principalId, detail: { status } });
  }

  setKillSwitch(actorId, on, reason = "") {
    this.#admin(actorId, "kill_switch", null);
    this.#kill = { on: !!on, by: actorId, reason: String(reason).slice(0, 500) };
    this.#log(actorId, "kill_switch", { detail: { on: !!on, reason: this.#kill.reason } });
  }

  approve(approverId, approvalId, note = "") { return this.#decide(approverId, approvalId, "approved", note); }
  reject(approverId, approvalId, note = "") { return this.#decide(approverId, approvalId, "rejected", note); }

  // ---------- execution ----------

  /**
   * Runs `handler` only if the principal holds a mandate for the action.
   * Order of checks: kill switch, principal status, permission and level, params, approval, rate limit, budget.
   * @param {string} principalId
   * @param {string} actionName
   * @param {unknown} params
   * @param {(ctx: { params: any, signal: AbortSignal, principal: string, action: string }) => Promise<any> | any} handler
   *        may return `{ result, costCents }`; without costCents the reserved estimate is charged
   * @param {{ scope?: string, approvalId?: string }} [opts]
   * @returns {Promise<{ status: "completed", result: any, costCents: number } | { status: "pending_approval", approvalId: string }>}
   */
  async execute(principalId, actionName, params, handler, { scope, approvalId } = {}) {
    if (typeof handler !== "function") throw new MandateError("bad_config", "handler must be a function");
    const p = this.#principals.get(principalId);
    if (!p) throw this.#deny(principalId, actionName, null, "Unknown principal", "unknown_principal");
    const a = this.#actions.get(actionName);
    if (!a) throw this.#deny(principalId, actionName, null, `Unknown action ${actionName}`, "unknown_action");
    if (this.#kill.on && p.kind !== "human") throw this.#deny(principalId, actionName, null, `Kill switch active: ${this.#kill.reason}`, "kill_switch");
    if (p.status !== "active") throw this.#deny(principalId, actionName, null, "Principal is suspended");
    if (!(p.actions.includes(actionName) || (p.kind === "human" && p.actions.includes("*")))) throw this.#deny(principalId, actionName, null, `Action ${actionName} is not in the principal's mandate`);
    if (p.level < a.level) throw this.#deny(principalId, actionName, null, `Level L${p.level} is below the required L${a.level}`);
    if (scope !== undefined && !this.#scopes.has(scope)) throw this.#deny(principalId, actionName, scope, `Unknown scope ${scope}`, "bad_config");

    // Validators may be async (zod parseAsync, remote schema checks): await them before hashing, then freeze a plain
    // copy. The hash, the approval check and the handler all use that same immutable snapshot.
    let clean, paramsHash;
    try {
      // The validator works on a private deep copy, so the caller cannot change the params while an async validator waits.
      const input = structuredClone(params);
      const v = a.validate ? (typeof a.validate === "function" ? a.validate(input) : a.validate.parse(input)) : input;
      clean = snapshot(v && typeof v.then === "function" ? await v : v ?? null);
      paramsHash = hashOf(clean);
    } catch (e) { throw this.#deny(principalId, actionName, scope ?? null, `Invalid params: ${e?.message ?? e}`, "invalid_params"); }
    // Re-check after the await: the kill switch or the principal status may have changed meanwhile.
    if (this.#kill.on && p.kind !== "human") throw this.#deny(principalId, actionName, null, `Kill switch active: ${this.#kill.reason}`, "kill_switch");
    if (p.status !== "active") throw this.#deny(principalId, actionName, null, "Principal is suspended");

    // Rate limit covers approval requests too, so an agent cannot flood humans with requests.
    if (p.rateLimit) {
      const t = this.#now().getTime();
      const recent = (this.#calls.get(p.id) ?? []).filter((x) => t - x < p.rateLimit.perMs);
      if (recent.length >= p.rateLimit.max) throw this.#deny(principalId, actionName, null, `Rate limit: ${p.rateLimit.max} per ${p.rateLimit.perMs} ms`, "rate_limited");
      recent.push(t); this.#calls.set(p.id, recent);
    }

    let approved = null;
    if (a.approval) {
      if (!approvalId) {
        this.#expireApprovals();
        const open = [...this.#approvals.values()].filter((x) => x.principal === principalId && x.status === "pending").length;
        if (open >= p.maxPendingApprovals) throw this.#deny(principalId, actionName, null, `Too many pending approvals: ${open} of ${p.maxPendingApprovals}`, "rate_limited");
        const id = this.#id();
        this.#approvals.set(id, { id, principal: principalId, action: actionName, scope: scope ?? null, paramsHash, status: "pending",
          requestedAt: this.#now().toISOString(), expiresAt: new Date(this.#now().getTime() + this.#approvalTtlMs).toISOString(), consumed: false });
        this.#log(principalId, "approval.requested", { action: actionName, target: id, detail: { scope: scope ?? null, params: redact(clean), paramsHash } });
        return { status: "pending_approval", approvalId: id };
      }
      const ap = this.#approvals.get(approvalId);
      const why = !ap ? "unknown approval" : ap.status !== "approved" ? `approval is ${ap.status}` : ap.consumed ? "approval already used"
        : ap.principal !== principalId || ap.action !== actionName || ap.scope !== (scope ?? null) ? "approval is for a different principal, action or scope"
        : ap.paramsHash !== paramsHash ? "params differ from the approved ones" : new Date(ap.expiresAt) < this.#now() ? "approval expired" : null;
      if (why) throw this.#deny(principalId, actionName, approvalId, `Approval invalid: ${why}`, "approval_invalid");
      approved = ap; // consumed only once the budget is reserved
    }

    let estimate;
    try { estimate = typeof a.estimateCents === "function" ? a.estimateCents(clean) : a.estimateCents; }
    catch (e) { throw this.#deny(principalId, actionName, null, `Cost estimate failed: ${e?.message ?? e}`, "bad_config"); }
    if (!isNonNegative(estimate)) throw this.#deny(principalId, actionName, null, "Cost estimate is not a non-negative number", "bad_config");
    const pools = [p.budget, ...(scope !== undefined ? [this.#scopes.get(scope)] : [])];
    for (const b of pools) {
      if (round(b.spent + b.reserved + estimate) > b.limit) {
        throw this.#deny(principalId, actionName, scope ?? null, `Budget exceeded: needs ${estimate} cents, available ${round(b.limit - b.spent - b.reserved)}`, "budget_exceeded");
      }
    }
    for (const b of pools) b.reserved = round(b.reserved + estimate);
    if (approved) approved.consumed = true;
    const runId = this.#id();
    this.#log(principalId, "execution.started", { action: actionName, target: runId, detail: { scope: scope ?? null, params: redact(clean), paramsHash, reservedCents: estimate, approvalId: approvalId ?? null } });

    const ctrl = new AbortController();
    let timer;
    try {
      const out = await Promise.race([
        Promise.resolve().then(() => handler({ params: clean, signal: ctrl.signal, principal: principalId, action: actionName })),
        new Promise((_, rej) => { timer = setTimeout(() => { ctrl.abort(); rej(new MandateError("timeout", `Handler exceeded ${a.timeoutMs} ms`)); }, a.timeoutMs); }),
      ]);
      const hasCost = out !== null && typeof out === "object" && "costCents" in out;
      const cost = hasCost ? out.costCents : estimate;
      if (!isNonNegative(cost)) throw new MandateError("handler_failed", "Handler returned an invalid costCents");
      const result = hasCost ? out.result : out;
      for (const b of pools) { b.reserved = round(b.reserved - estimate); b.spent = round(b.spent + cost); }
      let resultHash = null;
      try { resultHash = hashOf(result ?? null); } catch { /* results may hold non-JSON values; they are not audited by hash */ }
      this.#log(principalId, "execution.completed", { action: actionName, target: runId, detail: { costCents: cost, reservedCents: estimate, overrun: cost > estimate, resultHash } });
      return { status: "completed", result, costCents: cost };
    } catch (e) {
      // A known cost wins. When the cost is unknown (timeout: the provider may already have billed; or an error marked
      // costUncertain), charge the full reservation by default instead of releasing it.
      const uncertain = !isNonNegative(e?.costCents) && (e?.code === "timeout" || e?.costUncertain === true);
      const charged = isNonNegative(e?.costCents) ? e.costCents : uncertain && a.uncertainCost === "estimate" ? estimate : 0;
      for (const b of pools) { b.reserved = round(b.reserved - estimate); b.spent = round(b.spent + charged); }
      const err = e instanceof MandateError ? e : new MandateError("handler_failed", `Handler failed: ${e?.message ?? e}`, { cause: e?.name });
      this.#log(principalId, "execution.failed", { action: actionName, target: runId, detail: { code: err.code, message: redact(err.message), costCents: charged, costUncertain: uncertain } });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------- read side ----------

  budget(principalId) {
    const b = this.#principal(principalId).budget;
    return { limitCents: b.limit, spentCents: b.spent, reservedCents: b.reserved, availableCents: round(b.limit - b.spent - b.reserved) };
  }
  scopeBudget(id) {
    const b = this.#scopes.get(id);
    if (!b) throw new MandateError("bad_config", `Unknown scope ${id}`);
    return { limitCents: b.limit, spentCents: b.spent, reservedCents: b.reserved, availableCents: round(b.limit - b.spent - b.reserved) };
  }
  approvals(filter = {}) {
    return [...this.#approvals.values()].filter((a) => !filter.status || a.status === filter.status).map((a) => ({ ...a }));
  }
  principal(id) { const p = this.#principal(id); return { id: p.id, kind: p.kind, level: p.level, actions: [...p.actions], status: p.status }; }
  killSwitch() { return { ...this.#kill }; }
  ledger() { return this.#store.all(); }
  /**
   * Verifies the ledger. Pass checkpoints stored outside this process to also detect truncation and full rewrites.
   * @param {{ checkpoints?: Array<{ seq: number, hash: string }> }} [opts]
   */
  verify(opts) { return verifyChain(this.#store.all(), opts); }

  /**
   * Records a checkpoint entry and returns `{ seq, hash, at }` of that entry. Store the returned object somewhere the
   * ledger writer cannot change (another system, a signed log, a printed record): `verify({ checkpoints })` then detects
   * a truncated or fully rewritten ledger up to that point. Without an external copy, a checkpoint proves nothing.
   */
  checkpoint(actorId, note = "") {
    this.#admin(actorId, "checkpoint", null);
    this.#log(actorId, "checkpoint", { detail: { note: redact(String(note).slice(0, 200)) } });
    const last = this.#store.last();
    return { seq: last.seq, hash: last.hash, at: last.at };
  }

  // ---------- internals ----------

  #principal(id) {
    const p = this.#principals.get(id);
    if (!p) throw new MandateError("unknown_principal", `Unknown principal ${id}`);
    return p;
  }
  #admin(actorId, what, target) {
    const p = this.#principals.get(actorId);
    if (!p || p.kind !== "human" || !p.canAdminister || p.status !== "active") throw this.#deny(actorId, what, target, "Only an active human administrator can do this");
    return p;
  }
  #decide(approverId, approvalId, status, note) {
    const ap = this.#approvals.get(approvalId);
    const who = this.#principals.get(approverId);
    if (!who || who.kind !== "human" || !who.canApprove || who.status !== "active") throw this.#deny(approverId, `approval.${status}`, approvalId, "Only an active human approver can decide");
    if (!ap) throw new MandateError("approval_invalid", `Unknown approval ${approvalId}`);
    if (ap.principal === approverId) throw this.#deny(approverId, `approval.${status}`, approvalId, "Requester and approver must differ");
    if (ap.status !== "pending") throw new MandateError("conflict", `Approval is already ${ap.status}`);
    if (new Date(ap.expiresAt) < this.#now()) { ap.status = "expired"; throw new MandateError("approval_invalid", "Approval expired"); }
    ap.status = status; ap.decidedBy = approverId; ap.decidedAt = this.#now().toISOString();
    this.#log(approverId, `approval.${status}`, { target: approvalId, action: ap.action, detail: { principal: ap.principal, note: redact(String(note).slice(0, 500)) } });
    return { ...ap };
  }
  #expireApprovals() {
    const now = this.#now();
    for (const [id, ap] of this.#approvals) {
      if (ap.status === "pending" && new Date(ap.expiresAt) < now) ap.status = "expired";
      // keep finished approvals one extra TTL for inspection, then drop them so the map stays bounded
      if (ap.status !== "pending" && now.getTime() - new Date(ap.expiresAt).getTime() > this.#approvalTtlMs) this.#approvals.delete(id);
    }
  }
  #deny(actor, action, target, reason, code = "denied") {
    this.#log(actor ?? "unknown", "denied", { action, target, detail: { code, reason: redact(reason) } });
    return new MandateError(code, reason);
  }
  #log(actor, event, { action = null, target = null, detail = {} } = {}) {
    const last = this.#store.last();
    const entry = chainEntry(last?.hash ?? GENESIS, (last?.seq ?? 0) + 1, { at: this.#now().toISOString(), actor: String(actor), event, action, target, detail: redact(detail) });
    this.#store.append(entry);
  }
}
