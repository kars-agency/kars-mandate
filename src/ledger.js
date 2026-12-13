// SPDX-License-Identifier: Apache-2.0
// Tamper-evident audit ledger: every entry chains the SHA-256 of the previous one.
import { createHash } from "node:crypto";

export const GENESIS = "0".repeat(64);

const SECRET_KEY = /(pass(word)?|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|credential)/i;
const SECRET_VALUE = [
  /\bsk-[A-Za-z0-9_-]{8,}/g, // OpenAI-style and LiteLLM virtual keys
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab tokens
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/**
 * Deterministic JSON: object keys sorted, so the same value always hashes the same way.
 * Strict on purpose: only JSON data is accepted (null, booleans, finite numbers, strings, arrays, plain objects).
 * Dates, Maps, Sets, BigInts, functions, class instances, NaN/Infinity and cycles throw a TypeError, because
 * they would otherwise collapse to the same text and let different values share one hash.
 * Object properties whose value is undefined are omitted (as JSON.stringify does); -0 is written as 0.
 */
export function canonical(value) {
  const seen = new Set();
  const walk = (v, where) => {
    if (v === null) return "null";
    switch (typeof v) {
      case "string": return JSON.stringify(v);
      case "boolean": return v ? "true" : "false";
      case "number":
        if (!Number.isFinite(v)) throw new TypeError(`Unsupported value at ${where}: ${v}`);
        return JSON.stringify(Object.is(v, -0) ? 0 : v);
      case "object": break;
      default: throw new TypeError(`Unsupported type at ${where}: ${typeof v}`);
    }
    if (seen.has(v)) throw new TypeError(`Circular reference at ${where}`);
    seen.add(v);
    let out;
    if (Array.isArray(v)) {
      out = `[${Array.from(v, (x, i) => (x === undefined ? "null" : walk(x, `${where}[${i}]`))).join(",")}]`;
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`Unsupported object at ${where}: ${v?.constructor?.name ?? "unknown"}`);
      if (Object.getOwnPropertySymbols(v).length) throw new TypeError(`Unsupported symbol keys at ${where}`);
      out = `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${walk(v[k], `${where}.${k}`)}`).join(",")}}`;
    }
    seen.delete(v);
    return out;
  };
  return value === undefined ? "null" : walk(value, "$");
}

/** Immutable, plain copy of JSON data (validated by canonical()): what is approved is exactly what runs. */
export function snapshot(value) {
  const freeze = (v) => { if (v && typeof v === "object") { Object.freeze(v); for (const k of Object.keys(v)) freeze(v[k]); } return v; };
  return freeze(JSON.parse(canonical(value)));
}

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const hashOf = (value) => sha256(canonical(value));

/** Returns a copy with secret-looking keys and values replaced by "[REDACTED]". Never mutates the input. */
export function redact(value, depth = 0) {
  if (depth > 20) return "[TRUNCATED]";
  if (typeof value === "string") {
    let out = value;
    for (const re of SECRET_VALUE) out = out.replace(re, "[REDACTED]");
    return out.length > 2000 ? `${out.slice(0, 2000)}…[TRUNCATED]` : out;
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? "[REDACTED]" : redact(v, depth + 1);
  return out;
}

/** Builds the next ledger entry from the previous hash. */
export function chainEntry(prevHash, seq, fields) {
  const body = { seq, prev_hash: prevHash, ...fields };
  return { ...body, hash: hashOf(body) };
}

/**
 * Verifies the whole chain.
 * The hash chain detects edits, insertions and removals inside the entries it is given. On its own it cannot detect
 * a truncated tail or a chain rewritten from the start: for that, pass checkpoints kept outside the ledger
 * (see Mandate#checkpoint). Every checkpoint must match the entry with the same seq.
 * @param {Array<object>} entries in sequence order
 * @param {{ checkpoints?: Array<{ seq: number, hash: string }> }} [opts]
 * @returns {{ ok: true, count: number, checkpoints?: number } | { ok: false, brokenAt: number, reason: string }}
 */
export function verifyChain(entries, { checkpoints = [] } = {}) {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const { hash, ...body } = entries[i];
    if (body.seq !== i + 1) return { ok: false, brokenAt: i + 1, reason: "sequence gap" };
    if (body.prev_hash !== prev) return { ok: false, brokenAt: body.seq, reason: "prev_hash mismatch" };
    let h;
    try { h = hashOf(body); } catch { return { ok: false, brokenAt: body.seq, reason: "unhashable entry" }; }
    if (h !== hash) return { ok: false, brokenAt: body.seq, reason: "hash mismatch" };
    prev = hash;
  }
  for (const c of checkpoints) {
    if (!Number.isInteger(c?.seq) || c.seq < 1) return { ok: false, brokenAt: 0, reason: "invalid checkpoint" };
    if (c.seq > entries.length) return { ok: false, brokenAt: entries.length + 1, reason: "ledger shorter than checkpoint (truncated)" };
    if (entries[c.seq - 1].hash !== c.hash) return { ok: false, brokenAt: c.seq, reason: "checkpoint mismatch (rewritten)" };
  }
  return checkpoints.length ? { ok: true, count: entries.length, checkpoints: checkpoints.length } : { ok: true, count: entries.length };
}
