// SPDX-License-Identifier: Apache-2.0

/** Error raised by Mandate. `code` is stable and safe to branch on. */
export class MandateError extends Error {
  /**
   * @param {string} code  one of: denied, invalid_params, unknown_principal, unknown_action,
   *                       budget_exceeded, approval_required, approval_invalid, rate_limited,
   *                       kill_switch, timeout, handler_failed, conflict, bad_config
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MandateError";
    this.code = code;
    this.details = details;
  }
}
