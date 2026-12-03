// app/api/auth/before-user-created/route.test.ts
import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from './route';

const KEY = Buffer.from('route-test-signing-key-0123456789');
const SECRET = `v1,whsec_${KEY.toString('base64')}`;

function hookRequest(payload: unknown, { secretKey = KEY, rawBody }: { secretKey?: Buffer; rawBody?: string } = {}) {
  const body = rawBody ?? JSON.stringify(payload);
  const id = 'msg_test';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', secretKey).update(`${id}.${timestamp}.${body}`).digest('base64');
  return new NextRequest('https://app.example/api/auth/before-user-created', {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${sig}`,
    },
  });
}

const signup = (email: string) => ({ metadata: { name: 'before-user-created' }, user: { email } });

describe('POST /api/auth/before-user-created', () => {
  beforeEach(() => {
    vi.stubEnv('SUPABASE_AUTH_HOOK_SECRET', SECRET);
    vi.stubEnv('ALLOWED_EMAILS', 'player@example.com, Owner@Example.com');
    vi.stubEnv('NODE_ENV', 'production');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('allows an invited email with an empty JSON body', async () => {
    const res = await POST(hookRequest(signup('owner@example.com')));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
  });

  it('refuses an email that is not on the list, in the shape Supabase expects', async () => {
    const res = await POST(hookRequest(signup('stranger@example.com')));
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({
      error: { http_code: 403, message: 'RoleVerse is invite-only, and this account is not on the invite list.' },
    });
  });

  it('refuses everyone in production when ALLOWED_EMAILS is empty', async () => {
    vi.stubEnv('ALLOWED_EMAILS', '');
    expect((await POST(hookRequest(signup('player@example.com')))).status).toBe(403);
  });

  it('refuses a request signed with the wrong secret', async () => {
    const res = await POST(hookRequest(signup('player@example.com'), { secretKey: Buffer.from('wrong') }));
    expect(res.status).toBe(401);
  });

  it('refuses when the hook secret is not configured', async () => {
    vi.stubEnv('SUPABASE_AUTH_HOOK_SECRET', '');
    expect((await POST(hookRequest(signup('player@example.com')))).status).toBe(500);
  });

  it('refuses a payload with no email or unreadable JSON', async () => {
    expect((await POST(hookRequest({ user: {} }))).status).toBe(403);
    expect((await POST(hookRequest(null, { rawBody: '{not json' }))).status).toBe(400);
  });
});
