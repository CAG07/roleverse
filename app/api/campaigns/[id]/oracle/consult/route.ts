// app/api/campaigns/[id]/oracle/consult/route.ts
// POST — "My Oracle" consultation. Rate-limited (rolling daily cap, real
// Anthropic API cost), retrieval-grounded against the campaign's own
// uploaded oracle-reference content (source_type = 'oracle_ref'), and
// appended to the given session's transcript as a role: 'oracle' entry —
// see lib/oracle/consult-oracle.ts for the grounding/tool-use design.
//
// This is deliberately NOT routed through lib/mcp/coordinator.ts — it never
// touches routeMessage() or AgentRole. See consult-oracle.ts's header.

import { NextRequest, NextResponse } from 'next/server';

import { createClient } from '@/lib/supabase/server';
import { consumeAiQuota, isAiQuotaExhausted, quotaExceededResponse } from '@/lib/usage/quota';
import {
  runOracleConsult,
  retrieveOracleContext,
  MAX_ORACLE_CONSULTS_PER_DAY,
  NO_REFERENCE_MESSAGE,
} from '@/lib/oracle/consult-oracle';
import { clientErrorMessage } from '@/lib/security/client-error';

type RouteParams = { params: Promise<{ id: string }> };
type Supabase = Awaited<ReturnType<typeof createClient>>;

const RESET_WINDOW_MS = 24 * 60 * 60 * 1000;

async function authAndCampaign(campaignId: string) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { error: 'Unauthorized', status: 401, user: null, supabase: null, oracleState: null };
  }

  const { data: campaign } = await supabase
    .from('campaigns')
    .select('id, owner_id, oracle_state, oracle_consult_count, oracle_consult_reset_at')
    .eq('id', campaignId)
    .single();

  if (!campaign || campaign.owner_id !== user.id) {
    return { error: 'Campaign not found', status: 404, user: null, supabase: null, oracleState: null };
  }

  return {
    error: null,
    status: 200,
    user,
    supabase,
    oracleState: (campaign.oracle_state as string | null) ?? null,
    currentCount: (campaign.oracle_consult_count as number) ?? 0,
    resetAt: campaign.oracle_consult_reset_at as string,
  };
}

function campaignWindow(currentCount: number, resetAt: string) {
  const windowExpired = Date.now() - new Date(resetAt).getTime() > RESET_WINDOW_MS;
  return { windowExpired, effectiveCount: windowExpired ? 0 : currentCount };
}

/** Soft anti-abuse guard, not a security boundary — fetch-then-conditional-update
 *  is good enough for a single-owner campaign's occasional consultations. Rolling
 *  daily window: resets the counter (and the window) once >24h have elapsed. */
async function tryConsumeConsult(
  supabase: Supabase,
  campaignId: string,
  currentCount: number,
  resetAt: string
): Promise<boolean> {
  const { windowExpired, effectiveCount } = campaignWindow(currentCount, resetAt);
  if (effectiveCount >= MAX_ORACLE_CONSULTS_PER_DAY) return false;

  const { data } = await supabase
    .from('campaigns')
    .update({
      oracle_consult_count: effectiveCount + 1,
      oracle_consult_reset_at: windowExpired ? new Date().toISOString() : resetAt,
    })
    .eq('id', campaignId)
    .eq('oracle_consult_count', currentCount)
    .eq('oracle_consult_reset_at', resetAt)
    .select('id');

  return (data?.length ?? 0) > 0;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const { error, status, user, supabase, oracleState, currentCount, resetAt } = await authAndCampaign(id);

  if (error || !user || !supabase) {
    return NextResponse.json({ error }, { status });
  }

  let body: { sessionId?: string; question?: string };
  try {
    body = (await request.json()) as { sessionId?: string; question?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body.sessionId || !body.question?.trim()) {
    return NextResponse.json({ error: 'sessionId and question are required' }, { status: 400 });
  }

  const { data: session } = await supabase
    .from('sessions')
    .select('id, campaign_id, user_id')
    .eq('id', body.sessionId)
    .eq('user_id', user.id)
    .single();
  if (!session || session.campaign_id !== id) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const question = body.question.trim();

  const appendTranscript = async (answer: string) => {
    const { error: transcriptError } = await supabase.rpc('append_session_transcript', {
      p_session_id: body.sessionId,
      p_entries: [
        {
          role: 'oracle',
          content: `Q: ${question}\nA: ${answer}`,
          timestamp: new Date().toISOString(),
        },
      ],
    });
    if (transcriptError) {
      console.error('[oracle consult] Failed to append transcript entry:', transcriptError.message);
    }
  };

  const count = currentCount ?? 0;
  const windowStart = resetAt ?? new Date().toISOString();
  const campaignLimitResponse = () =>
    NextResponse.json(
      {
        error: `This campaign has reached its limit of ${MAX_ORACLE_CONSULTS_PER_DAY} oracle consultations for today. Try again later, or use Quick Oracle instead.`,
      },
      { status: 429 }
    );

  try {
    // Refuse up front, spending nothing, when either limit is already used
    // up: retrieval below makes a paid embedding call (Voyage), which the
    // Anthropic spend limit doesn't cover.
    if (campaignWindow(count, windowStart).effectiveCount >= MAX_ORACLE_CONSULTS_PER_DAY) {
      return campaignLimitResponse();
    }
    if (await isAiQuotaExhausted(supabase, user.id, 'oracle_consult')) {
      return quotaExceededResponse('oracle_consult');
    }

    // Retrieval happens BEFORE the limits are consumed — a knowably-empty
    // consultation (nothing indexed, or nothing relevant to this question)
    // costs no quota and no Anthropic API call.
    const matches = await retrieveOracleContext(id, question);
    if (matches.length === 0) {
      await appendTranscript(NO_REFERENCE_MESSAGE);
      return NextResponse.json({ answer: NO_REFERENCE_MESSAGE, groundedChunks: 0, usedRolls: [] });
    }

    // Daily cap first, then the campaign window, so a refusal from either
    // doesn't spend the other. (Losing the rare race in tryConsumeConsult
    // costs one daily unit.) Fails open on RPC error; see lib/usage/quota.ts.
    if (!(await consumeAiQuota(supabase, 'oracle_consult')).allowed) {
      return quotaExceededResponse('oracle_consult');
    }
    if (!(await tryConsumeConsult(supabase, id, count, windowStart))) {
      return campaignLimitResponse();
    }

    const result = await runOracleConsult({ matches, question, oracleState });
    await appendTranscript(result.answer);

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: clientErrorMessage(err, 'Oracle consultation failed', 'oracle-consult') },
      { status: 502 }
    );
  }
}
