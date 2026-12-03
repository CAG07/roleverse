// lib/security/webhook-signature.ts
// Verifies Standard Webhooks signatures (https://www.standardwebhooks.com),
// the scheme Supabase Auth uses to sign HTTP hook requests.
//
// Supabase shows the secret as "v1,whsec_<base64>". The base64 part is the
// HMAC-SHA256 key. Each request carries three headers:
//   webhook-id         a unique message id
//   webhook-timestamp  UNIX seconds
//   webhook-signature  space-separated "v1,<base64 signature>" entries
// The signature covers "<id>.<timestamp>.<raw body>".
//
// Built on node:crypto so it needs no new dependency.

import { createHmac, timingSafeEqual } from 'node:crypto';

/** Requests older or newer than this are rejected, which blocks replays. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

export interface WebhookHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

/** The HMAC key from a secret given as "v1,whsec_<base64>", "whsec_<base64>" or bare base64. */
function secretKey(secret: string): Buffer {
  const base64 = secret.trim().replace(/^v1,/, '').replace(/^whsec_/, '');
  return Buffer.from(base64, 'base64');
}

/**
 * True when the headers carry a valid, current signature for this exact body.
 * `nowSeconds` is injectable for tests.
 */
export function verifyWebhookSignature(
  rawBody: string,
  headers: WebhookHeaders,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !secret.trim()) return false;

  const sentAt = Number(timestamp);
  if (!Number.isInteger(sentAt) || Math.abs(nowSeconds - sentAt) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }

  const key = secretKey(secret);
  if (key.length === 0) return false;

  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest();

  return signature.split(' ').some((entry) => {
    const [version, value] = entry.split(',', 2);
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
