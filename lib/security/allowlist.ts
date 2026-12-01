// lib/security/allowlist.ts
// Invite-only email allowlist, read from the ALLOWED_EMAILS env var
// (comma-separated). Checked by lib/supabase/middleware.ts on every page and
// /api request.
//
// Google is the only sign-in method, so the email Supabase reports is the
// verified address of the user's Google account. Google itself can't be the
// gate: an app that asks only for basic sign-in scopes can be used by any
// Google account, so the check has to happen here.
//
// Fails CLOSED in production: if ALLOWED_EMAILS is unset or empty, nobody is
// allowed. (It used to skip the check entirely, which let every Google
// account in.) Outside production an empty list allows everyone, so local
// development works without extra setup.

export function parseAllowedEmails(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
}

export function isEmailAllowed(
  email: string | null | undefined,
  raw: string | undefined = process.env.ALLOWED_EMAILS,
  nodeEnv: string | undefined = process.env.NODE_ENV
): boolean {
  const allowed = parseAllowedEmails(raw);

  if (allowed.length === 0) {
    if (nodeEnv === 'production') {
      console.error('[allowlist] ALLOWED_EMAILS is not set; denying all users.');
      return false;
    }
    return true;
  }

  const normalized = (email ?? '').trim().toLowerCase();
  return normalized.length > 0 && allowed.includes(normalized);
}
