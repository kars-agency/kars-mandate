// SPDX-License-Identifier: Apache-2.0
export type MandateErrorCode =
  | "denied" | "invalid_params" | "unknown_principal" | "unknown_action" | "budget_exceeded"
  | "approval_required" | "approval_invalid" | "rate_limited" | "kill_switch" | "timeout"
  | "handler_failed" | "conflict" | "bad_config";

export class MandateError extends Error {
  code: MandateErrorCode;
  details: Record<string, unknown>;
  constructor(code: MandateErrorCode, message: string, details?: Record<string, unknown>);
}

export interface LedgerEntry {
  seq: number;
  prev_hash: string;
  hash: string;
  at: string;
  actor: string;
  event: string;
  action: string | null;
  target: string | null;
  detail: Record<string, unknown>;
}

export interface Store {
  append(entry: LedgerEntry): void;
  all(): LedgerEntry[];
  last(): LedgerEntry | null;
}

export class MemoryStore implements Store {
  append(entry: LedgerEntry): void;
  all(): LedgerEntry[];
  last(): LedgerEntry | null;
}

export class JsonlFileStore implements Store {
  constructor(file: string);
  append(entry: LedgerEntry): void;
  all(): LedgerEntry[];
  last(): LedgerEntry | null;
  close(): void;
}

export interface ActionDefinition<P = any> {
  level?: number;
  approval?: boolean;
  estimateCents?: number | ((params: P) => number);
  validate?: ((params: unknown) => P) | { parse(params: unknown): P };
  timeoutMs?: number;
  description?: string;
}

export interface PrincipalDefinition {
  id: string;
  kind: "agent" | "service" | "human";
  level?: number;
  actions?: string[];
  budgetCents?: number;
  rateLimit?: { max: number; perMs: number };
  canApprove?: boolean;
  canAdminister?: boolean;
}

export interface Budget { limitCents: number; spentCents: number; reservedCents: number; availableCents: number }

export interface Approval {
  id: string; principal: string; action: string; scope: string | null; paramsHash: string;
  status: "pending" | "approved" | "rejected" | "expired"; requestedAt: string; expiresAt: string;
  consumed: boolean; decidedBy?: string; decidedAt?: string;
}

export interface HandlerContext<P = any> { params: P; signal: AbortSignal; principal: string; action: string }

export type ExecuteResult<R = any> =
  | { status: "completed"; result: R; costCents: number }
  | { status: "pending_approval"; approvalId: string };

export class Mandate {
  constructor(opts?: { store?: Store; now?: () => Date; idFactory?: () => string; defaultTimeoutMs?: number; approvalTtlMs?: number });
  defineAction<P = any>(name: string, def?: ActionDefinition<P>): this;
  registerPrincipal(def: PrincipalDefinition): this;
  defineScope(id: string, opts: { budgetCents: number }): this;
  setStatus(actorId: string, principalId: string, status: "active" | "suspended"): void;
  setKillSwitch(actorId: string, on: boolean, reason?: string): void;
  approve(approverId: string, approvalId: string, note?: string): Approval;
  reject(approverId: string, approvalId: string, note?: string): Approval;
  execute<R = any, P = any>(
    principalId: string, action: string, params: unknown,
    handler: (ctx: HandlerContext<P>) => Promise<R | { result: R; costCents: number }> | R | { result: R; costCents: number },
    opts?: { scope?: string; approvalId?: string },
  ): Promise<ExecuteResult<R>>;
  budget(principalId: string): Budget;
  scopeBudget(id: string): Budget;
  approvals(filter?: { status?: Approval["status"] }): Approval[];
  principal(id: string): { id: string; kind: string; level: number; actions: string[]; status: "active" | "suspended" };
  killSwitch(): { on: boolean; by: string | null; reason: string | null };
  ledger(): LedgerEntry[];
  verify(): { ok: true; count: number } | { ok: false; brokenAt: number; reason: string };
}

export const GENESIS: string;
export function verifyChain(entries: LedgerEntry[]): { ok: true; count: number } | { ok: false; brokenAt: number; reason: string };
export function redact<T>(value: T): T;
export function hashOf(value: unknown): string;
export function canonical(value: unknown): string;
export function costCentsFromLiteLLM(headers: Headers | Record<string, string | undefined>): number | undefined;
export function guardTool(
  mandate: Mandate,
  opts: { action: string; principal: string | ((extra: any) => string); scope?: string | ((args: any, extra: any) => string | undefined) },
  handler: (args: any, extra: any, signal: AbortSignal) => Promise<any>,
): (args: any, extra?: any) => Promise<any>;
