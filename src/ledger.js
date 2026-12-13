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

/** Deterministic JSON: object keys sorted, so the same value always hashes the same way. */
export function canonical(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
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
 * @param {Array<object>} entries in sequence order
 * @returns {{ ok: true, count: number } | { ok: false, brokenAt: number, reason: string }}
 */
export function verifyChain(entries) {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const { hash, ...body } = entries[i];
    if (body.seq !== i + 1) return { ok: false, brokenAt: i + 1, reason: "sequence gap" };
    if (body.prev_hash !== prev) return { ok: false, brokenAt: body.seq, reason: "prev_hash mismatch" };
    if (hashOf(body) !== hash) return { ok: false, brokenAt: body.seq, reason: "hash mismatch" };
    prev = hash;
  }
  return { ok: true, count: entries.length };
}
