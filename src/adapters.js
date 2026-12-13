// SPDX-License-Identifier: Apache-2.0
// Small, dependency-free adapters for common integrations.
import { MandateError } from "./errors.js";

/**
 * Reads the real cost of a call made through a LiteLLM proxy (`x-litellm-response-cost`, in USD)
 * and returns it in cents. Returns `undefined` when the header is missing or malformed,
 * so the caller can fall back to the reserved estimate.
 * @param {Headers | Record<string, string | undefined>} headers
 */
export function costCentsFromLiteLLM(headers) {
  const raw = typeof headers?.get === "function" ? headers.get("x-litellm-response-cost") : headers?.["x-litellm-response-cost"];
  const usd = Number(raw);
  return raw != null && raw !== "" && Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 100 * 1e6) / 1e6 : undefined;
}

/**
 * Wraps an MCP tool handler (the `(args, extra) => CallToolResult` callback used by MCP servers)
 * so that every call goes through a Mandate. No MCP SDK dependency: it only shapes the result.
 * @param {import("./mandate.js").Mandate} mandate
 * @param {{ action: string, principal: string | ((extra: any) => string), scope?: string | ((args: any, extra: any) => string | undefined) }} opts
 * @param {(args: any, extra: any, signal: AbortSignal) => Promise<any>} handler returns an MCP CallToolResult, optionally `{ result, costCents }`
 */
export function guardTool(mandate, { action, principal, scope }, handler) {
  return async (args, extra = {}) => {
    const who = typeof principal === "function" ? principal(extra) : principal;
    const sc = typeof scope === "function" ? scope(args, extra) : scope;
    try {
      const r = await mandate.execute(who, action, args, ({ params, signal }) => handler(params, extra, signal), { scope: sc, approvalId: extra?._meta?.approvalId });
      if (r.status === "pending_approval") {
        return { isError: true, content: [{ type: "text", text: `Approval required before ${action} can run. Approval id: ${r.approvalId}` }] };
      }
      return r.result;
    } catch (e) {
      if (!(e instanceof MandateError)) throw e;
      return { isError: true, content: [{ type: "text", text: `${e.code}: ${e.message}` }] };
    }
  };
}
