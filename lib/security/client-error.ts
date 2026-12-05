// lib/security/client-error.ts
// Keeps internal error text (database, storage and API errors, missing
// environment variables) out of responses sent to the browser.

/** An error whose message is written for players and is safe to show them. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

/** Shown when the app's Anthropic account has reached its spending limit. */
export const API_BUDGET_MESSAGE =
  "RoleVerse has reached its AI spending limit for now, so it can't reply. Play can continue once the limit resets or is raised.";

/**
 * Whether an Anthropic API error means the account's spending limit or
 * credit has run out (rather than a passing failure worth retrying). Every
 * call fails until the limit resets, so players are told plainly instead of
 * retrying. The exact wording Anthropic uses can't be checked without
 * reaching the limit, so the match is deliberately broad.
 */
export function isApiBudgetError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { status, message } = err as { status?: unknown; message?: unknown };
  if (typeof status !== 'number' || ![400, 402, 403, 429].includes(status)) return false;
  return typeof message === 'string' && /credit balance|usage limit|spend(ing)? limit|billing/i.test(message);
}

/**
 * The message to send to the browser: a UserFacingError's own text, the
 * spending-limit message, or `fallback` for anything else. Anything else is
 * logged in full on the server.
 */
export function clientErrorMessage(err: unknown, fallback: string, logLabel: string): string {
  if (err instanceof UserFacingError) return err.message;
  console.error(`[${logLabel}]`, err);
  return isApiBudgetError(err) ? API_BUDGET_MESSAGE : fallback;
}
