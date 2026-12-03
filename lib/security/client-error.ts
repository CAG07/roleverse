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

/**
 * The message to send to the browser: a UserFacingError's own text, or
 * `fallback` for anything else. Anything else is logged in full on the server.
 */
export function clientErrorMessage(err: unknown, fallback: string, logLabel: string): string {
  if (err instanceof UserFacingError) return err.message;
  console.error(`[${logLabel}]`, err);
  return fallback;
}
