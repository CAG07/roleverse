// lib/usage/quota.test.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AI_DAILY_QUOTAS, consumeAiQuota, isAiQuotaExhausted, quotaExceededMessage } from './quota';

afterEach(() => vi.restoreAllMocks());

function clientReturning(result: { data: unknown; error: unknown }) {
  const rpc = vi.fn().mockResolvedValue(result);
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('consumeAiQuota', () => {
  it('calls the RPC with only the action name', async () => {
    const { client, rpc } = clientReturning({ data: 1, error: null });
    await consumeAiQuota(client, 'npc_generate');
    expect(rpc).toHaveBeenCalledWith('consume_ai_quota', { p_action: 'npc_generate' });
  });

  it('allows while under the cap', async () => {
    const { client } = clientReturning({ data: 3, error: null });
    expect(await consumeAiQuota(client, 'oracle_consult')).toEqual({
      allowed: true,
      limit: AI_DAILY_QUOTAS.oracle_consult.limit,
    });
  });

  it('refuses when the RPC returns null (cap reached)', async () => {
    const { client } = clientReturning({ data: null, error: null });
    expect((await consumeAiQuota(client, 'map_page_read')).allowed).toBe(false);
  });

  it('fails open when the RPC errors', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client } = clientReturning({ data: null, error: { message: 'boom' } });
    expect((await consumeAiQuota(client, 'session_summary')).allowed).toBe(true);
  });
});

function clientWithRow(result: { data: unknown; error: unknown }) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  const from = vi.fn().mockReturnValue(query);
  return { client: { from } as unknown as SupabaseClient, from, query };
}

describe('isAiQuotaExhausted', () => {
  it("reads the user's row for today's UTC date and this action", async () => {
    const { client, from, query } = clientWithRow({ data: null, error: null });
    await isAiQuotaExhausted(client, 'user-1', 'oracle_consult');
    expect(from).toHaveBeenCalledWith('ai_usage_daily');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'user-1');
    expect(query.eq).toHaveBeenCalledWith('day', new Date().toISOString().slice(0, 10));
    expect(query.eq).toHaveBeenCalledWith('action', 'oracle_consult');
  });

  it('is false with no row yet, and below the cap', async () => {
    expect(await isAiQuotaExhausted(clientWithRow({ data: null, error: null }).client, 'u', 'map_scan_start')).toBe(false);
    expect(
      await isAiQuotaExhausted(clientWithRow({ data: { usage_count: 9 }, error: null }).client, 'u', 'map_scan_start')
    ).toBe(false);
  });

  it('is true at the cap', async () => {
    expect(
      await isAiQuotaExhausted(clientWithRow({ data: { usage_count: 10 }, error: null }).client, 'u', 'map_scan_start')
    ).toBe(true);
  });

  it('fails open when the lookup errors', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      await isAiQuotaExhausted(clientWithRow({ data: null, error: { message: 'boom' } }).client, 'u', 'oracle_consult')
    ).toBe(false);
  });
});

describe('quotaExceededMessage', () => {
  it('states the limit and the reset time in full', () => {
    expect(quotaExceededMessage('character_generate')).toBe(
      "You've reached today's limit of 10 character generations. It resets at midnight UTC."
    );
  });
});

describe('AI_DAILY_QUOTAS', () => {
  it('matches the caps hardcoded in the latest consume_ai_quota migration', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    // The newest migration that (re)defines the function holds the live caps.
    const latest = readdirSync('supabase/migrations')
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .reverse()
      .find((f) =>
        readFileSync(`supabase/migrations/${f}`, 'utf8').includes('CREATE OR REPLACE FUNCTION public.consume_ai_quota')
      );
    const sql = readFileSync(`supabase/migrations/${latest}`, 'utf8');
    for (const [action, { limit }] of Object.entries(AI_DAILY_QUOTAS)) {
      expect(sql).toContain(`WHEN '${action}' THEN ${limit}`);
    }
  });
});
