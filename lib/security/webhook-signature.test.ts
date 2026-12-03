// lib/security/webhook-signature.test.ts
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { WEBHOOK_TOLERANCE_SECONDS, verifyWebhookSignature } from './webhook-signature';

const KEY = Buffer.from('test-signing-key-0123456789abcdef');
const SECRET = `v1,whsec_${KEY.toString('base64')}`;
const NOW = 1_800_000_000;

function sign(body: string, id = 'msg_1', timestamp = String(NOW), key = KEY) {
  const sig = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { id, timestamp, signature: `v1,${sig}` };
}

describe('verifyWebhookSignature', () => {
  const body = '{"user":{"email":"player@example.com"}}';

  it('accepts a valid signature, with or without the v1,whsec_ prefix on the secret', () => {
    expect(verifyWebhookSignature(body, sign(body), SECRET, NOW)).toBe(true);
    expect(verifyWebhookSignature(body, sign(body), KEY.toString('base64'), NOW)).toBe(true);
  });

  it('accepts when any of several signatures matches', () => {
    const headers = sign(body);
    headers.signature = `v1,bm90LWl0 ${headers.signature}`;
    expect(verifyWebhookSignature(body, headers, SECRET, NOW)).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(verifyWebhookSignature(body.replace('player', 'stranger'), sign(body), SECRET, NOW)).toBe(false);
  });

  it('rejects a signature made with a different secret', () => {
    expect(verifyWebhookSignature(body, sign(body, 'msg_1', String(NOW), Buffer.from('other')), SECRET, NOW)).toBe(false);
  });

  it('rejects stale or future timestamps', () => {
    const old = String(NOW - WEBHOOK_TOLERANCE_SECONDS - 1);
    expect(verifyWebhookSignature(body, sign(body, 'msg_1', old), SECRET, NOW)).toBe(false);
    const future = String(NOW + WEBHOOK_TOLERANCE_SECONDS + 1);
    expect(verifyWebhookSignature(body, sign(body, 'msg_1', future), SECRET, NOW)).toBe(false);
  });

  it('rejects missing headers, an empty secret, or a non-v1 signature', () => {
    const headers = sign(body);
    expect(verifyWebhookSignature(body, { ...headers, id: null }, SECRET, NOW)).toBe(false);
    expect(verifyWebhookSignature(body, { ...headers, signature: null }, SECRET, NOW)).toBe(false);
    expect(verifyWebhookSignature(body, headers, '', NOW)).toBe(false);
    expect(verifyWebhookSignature(body, { ...headers, signature: headers.signature.replace('v1,', 'v2,') }, SECRET, NOW)).toBe(false);
  });
});
