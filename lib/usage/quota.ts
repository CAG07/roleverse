// lib/usage/quota.ts
// Per-user daily caps on AI-backed endpoints (everything except chat
// messages, which use lib/sessions/rate-limit.ts).
//
// Display text ONLY. The real caps are literals inside consume_ai_quota
// (supabase/migrations/20261130000000_ai_usage_quotas.sql), which takes no
// cap argument so a direct RPC call can't raise its own limit. Changing a cap
// means updating both this table AND a new migration that replaces that
// function.

import type { SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

export const AI_DAILY_QUOTAS = {
  character_generate: { limit: 10, label: 'character generations' },
  npc_generate: { limit: 15, label: 'NPC generations' },
  oracle_consult: { limit: 20, label: 'oracle consultations' },
  session_summary: { limit: 10, label: 'session summaries' },
  module_ingest: { limit: 5, label: 'file indexing runs' },
  map_scan_start: { limit: 10, label: 'map scans started' },
  map_page_read: { limit: 60, label: 'map pages read' },
  map_room_check: { limit: 300, label: 'map rooms checked' },
} as const;

export type AiQuotaAction = keyof typeof AI_DAILY_QUOTAS;

export interface QuotaResult {
  allowed: boolean;
  limit: number;
}

/**
 * Consume one unit of `action` for the signed-in user. Call it after the
 * auth, ownership and free short-circuit checks, right before the paid call,
 * so a request that would fail anyway doesn't use up quota.
 *
 * Fails open on an RPC error, the same policy as the chat message cap: a
 * database hiccup must never lock a real player out. The Anthropic spend
 * limit is the backstop for that case.
 */
export async function consumeAiQuota(
  supabase: SupabaseClient,
  action: AiQuotaAction
): Promise<QuotaResult> {
  const limit = AI_DAILY_QUOTAS[action].limit;
  const { data, error } = await supabase.rpc('consume_ai_quota', { p_action: action });
  if (error) {
    console.warn(`[ai-quota] ${action} RPC failed, failing open:`, error);
    return { allowed: true, limit };
  }
  return { allowed: data !== null && data !== undefined, limit };
}

/**
 * Read-only check: true when the user has already used all of today's
 * `action` allowance. Spends nothing. Use it to refuse early, before work
 * that must not be wasted or undone (claiming a scan, an embedding call),
 * then still call consumeAiQuota right before the paid call; that call is
 * the real, atomic limit.
 *
 * Reads the user's own ai_usage_daily row (RLS allows SELECT of own rows).
 * "Today" is the UTC date, matching CURRENT_DATE in consume_ai_quota on
 * Supabase's UTC database. Fails open on error, like consumeAiQuota.
 */
export async function isAiQuotaExhausted(
  supabase: SupabaseClient,
  userId: string,
  action: AiQuotaAction
): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from('ai_usage_daily')
    .select('usage_count')
    .eq('user_id', userId)
    .eq('day', today)
    .eq('action', action)
    .maybeSingle();
  if (error) {
    console.warn(`[ai-quota] ${action} usage lookup failed, failing open:`, error);
    return false;
  }
  return ((data?.usage_count as number | undefined) ?? 0) >= AI_DAILY_QUOTAS[action].limit;
}

export function quotaExceededMessage(action: AiQuotaAction): string {
  const { limit, label } = AI_DAILY_QUOTAS[action];
  return `You've reached today's limit of ${limit} ${label}. It resets at midnight UTC.`;
}

export function quotaExceededResponse(action: AiQuotaAction): NextResponse {
  return NextResponse.json({ error: quotaExceededMessage(action) }, { status: 429 });
}
