// app/api/auth/before-user-created/route.ts
// Supabase Auth "Before User Created" HTTP hook. Supabase calls this before it
// creates any new account, and the account is created only if this allows it.
//
// The app's middleware already turns away signed-in users who aren't on
// ALLOWED_EMAILS, but by then Supabase has made them an account, and an
// account plus the public anon key reaches Supabase directly (database rows,
// storage uploads) without going through this app. Refusing here means a
// stranger never gets an account at all.
//
// It checks the same ALLOWED_EMAILS list as the middleware (lib/security/
// allowlist.ts), so that variable stays the one place to manage invites.
// Requests must carry a valid signature made with SUPABASE_AUTH_HOOK_SECRET.
// Anything unexpected (missing secret, bad signature, unreadable payload)
// refuses the sign-up. This only runs when an account is created, so
// existing players can always sign in.
//
// The middleware lets this path through without a session (Supabase calls it
// server to server); see lib/supabase/middleware.ts.

import { NextResponse, type NextRequest } from 'next/server';

import { isEmailAllowed } from '@/lib/security/allowlist';
import { verifyWebhookSignature } from '@/lib/security/webhook-signature';

const NOT_INVITED = 'RoleVerse is invite-only, and this account is not on the invite list.';

/** Supabase expects JSON, including for errors, in this shape. */
function refuse(httpCode: number, message: string) {
  return NextResponse.json({ error: { http_code: httpCode, message } }, { status: httpCode });
}

export async function POST(request: NextRequest) {
  const secret = process.env.SUPABASE_AUTH_HOOK_SECRET;
  if (!secret) {
    console.error('[auth-hook] SUPABASE_AUTH_HOOK_SECRET is not set; refusing sign-up.');
    return refuse(500, 'Sign-up is not available right now.');
  }

  const rawBody = await request.text();
  const signed = verifyWebhookSignature(
    rawBody,
    {
      id: request.headers.get('webhook-id'),
      timestamp: request.headers.get('webhook-timestamp'),
      signature: request.headers.get('webhook-signature'),
    },
    secret
  );
  if (!signed) {
    console.warn('[auth-hook] Rejected a request with a missing or invalid signature.');
    return refuse(401, 'Invalid signature.');
  }

  let email: unknown;
  try {
    email = (JSON.parse(rawBody) as { user?: { email?: unknown } }).user?.email;
  } catch {
    return refuse(400, 'Invalid payload.');
  }

  if (typeof email !== 'string' || !isEmailAllowed(email)) {
    return refuse(403, NOT_INVITED);
  }

  return NextResponse.json({}, { status: 200 });
}
