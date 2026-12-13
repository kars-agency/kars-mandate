// SPDX-License-Identifier: Apache-2.0
// Storage for the audit ledger. A store only appends and reads; it never edits or deletes entries.
import fs from "node:fs";
import path from "node:path";

/** In-memory store, for tests and short-lived processes. */
export class MemoryStore {
  #entries = [];
  append(entry) { this.#entries.push(structuredClone(entry)); }
  all() { return this.#entries.map((e) => structuredClone(e)); }
  last() { return this.#entries.at(-1) ?? null; }
  /** Test helper: lets tests simulate tampering. Not part of the store contract. */
  _unsafeEntries() { return this.#entries; }
}

/**
 * Append-only JSON Lines file. Each entry is written with a single appendFileSync call
 * and fsync'd, so a crash can lose at most the entry being written, never earlier ones.
 * One writer per file: use one Mandate instance per ledger file.
 */
export class JsonlFileStore {
  #file; #last = null; #fd;
  constructor(file) {
    this.#file = path.resolve(file);
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    if (fs.existsSync(this.#file)) this.#last = this.all().at(-1) ?? null;
    this.#fd = fs.openSync(this.#file, "a", 0o600);
  }
  append(entry) {
    fs.appendFileSync(this.#fd, `${JSON.stringify(entry)}\n`);
    fs.fsyncSync(this.#fd);
    this.#last = entry;
  }
  all() {
    if (!fs.existsSync(this.#file)) return [];
    return fs.readFileSync(this.#file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
  last() { return this.#last; }
  close() { fs.closeSync(this.#fd); }
}
