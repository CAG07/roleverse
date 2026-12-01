// lib/usage/quota.test.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AI_DAILY_QUOTAS, consumeAiQuota, quotaExceededMessage } from './quota';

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

describe('quotaExceededMessage', () => {
  it('states the limit and the reset time in full', () => {
    expect(quotaExceededMessage('character_generate')).toBe(
      "You've reached today's limit of 10 character generations. It resets at midnight UTC. Thanks for your patience during the beta!"
    );
  });
});

describe('AI_DAILY_QUOTAS', () => {
  it('matches the caps hardcoded in the consume_ai_quota migration', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync('supabase/migrations/20261130000000_ai_usage_quotas.sql', 'utf8');
    for (const [action, { limit }] of Object.entries(AI_DAILY_QUOTAS)) {
      expect(sql).toContain(`WHEN '${action}' THEN ${limit}`);
    }
  });
});
