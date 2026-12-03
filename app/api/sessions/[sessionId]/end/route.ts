// app/api/sessions/[sessionId]/end/route.ts
// POST /api/sessions/[sessionId]/end — mark a session as ended, then generate a summary.
// ended_at is set first so the session ends even if summary generation fails.
// Every session this call ends gets a summary (normally just one; more only if
// duplicates were open, e.g. from two tabs), so none is left without a recap.

import { NextRequest, NextResponse, after } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getGameSystem } from '@/lib/game-systems/registry';
import { generateSessionSummary, needsAiSummary } from '@/lib/sessions/generate-summary';
import { computePlayTimeSeconds } from '@/lib/sessions/play-time';
import { indexPendingSessionLogs } from '@/lib/sessions/index-session-log';
import { consumeAiQuota } from '@/lib/usage/quota';
import type { TranscriptEntry } from '@/lib/types/session';

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Load session and campaign in one pass
  const { data: session } = await supabase
    .from('sessions')
    .select('campaign_id')
    .eq('id', sessionId)
    .eq('user_id', user.id)
    .single();

  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const { data: campaign } = await supabase
    .from('campaigns')
    .select('game_system, ai_assist_enabled')
    .eq('id', session.campaign_id)
    .single();

  // Step 1: end all active sessions for this campaign (handles duplicates cleanly).
  // Returns the rows it ended, so an already-ended session (a double click) isn't
  // summarized twice.
  const { data: endedSessions, error: endError } = await supabase
    .from('sessions')
    .update({ ended_at: new Date().toISOString() })
    .eq('campaign_id', session.campaign_id)
    .eq('user_id', user.id)
    .is('ended_at', null)
    .select('id, started_at, transcript');

  if (endError) {
    return NextResponse.json({ error: endError.message }, { status: 500 });
  }

  // Save each ended session's play time, so pages showing it read one number
  // instead of loading the whole transcript. Runs whether or not AI Assist is on.
  await Promise.all(
    (endedSessions ?? []).map((ended) =>
      supabase
        .from('sessions')
        .update({ play_time_seconds: computePlayTimeSeconds(ended.started_at as string, ended.transcript) })
        .eq('id', ended.id)
    )
  );

  // Step 2: generate the summary after the response is sent — must not block the
  // response, but MUST still run to completion (a bare un-awaited promise has no
  // such guarantee on Vercel's serverless runtime; after() does). NPC rostering
  // happens live during play via the flagNpc tool, not at session end.
  //
  // Skipped entirely when AI Assist is off: a journal-mode session's transcript
  // is the player's own freeform writing (see JournalPanel.tsx), never something
  // sent to Claude on their behalf — that's the whole point of turning AI Assist
  // off, not just hiding the chat window.
  const aiAssistEnabled = (campaign?.ai_assist_enabled as boolean | null) ?? true;
  if (aiAssistEnabled && endedSessions && endedSessions.length > 0) {
    after(async () => {
      const systemId = (campaign?.game_system as string | undefined) ?? '';
      const gameSystemName = getGameSystem(systemId)?.name ?? systemId;

      for (const ended of endedSessions) {
        const transcript: TranscriptEntry[] = Array.isArray(ended.transcript)
          ? (ended.transcript as TranscriptEntry[])
          : [];

        // Per-user daily cap on summaries. Over the cap the session stays
        // ended and simply has no summary; the Game Master falls back to the
        // transcript, same as when generation fails. Short sessions get the
        // placeholder with no Anthropic call, so they don't count.
        if (needsAiSummary(transcript) && !(await consumeAiQuota(supabase, 'session_summary')).allowed) {
          console.warn(`[session-end] Daily summary limit reached; skipping summary for ${ended.id}`);
          continue;
        }

        try {
          const summary = await generateSessionSummary(transcript, gameSystemName);

          await supabase
            .from('sessions')
            .update({ summary, summary_generated_at: new Date().toISOString() })
            .eq('id', ended.id);
        } catch (err) {
          // Summary is a nice-to-have. Log and continue — session already ended above.
          // The Game Master falls back to this session's transcript when it has no summary.
          console.error(`[session-end] Summary generation failed for ${ended.id}:`, err);
        }
      }

      // Make this session (and any older ones not yet indexed) searchable, so
      // the Game Master and Lore Keeper can recall exact details later.
      await indexPendingSessionLogs(supabase, {
        id: session.campaign_id as string,
        ownerId: user.id,
        gameSystem: systemId,
      });
    });
  }

  return NextResponse.json({ success: true });
}
