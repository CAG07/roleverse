// lib/sessions/index-session-log.ts
// Makes past sessions searchable. When a session ends, its transcript is split
// into short excerpts and indexed in campaign_embeddings as 'session_log', so
// the Game Master and Lore Keeper can recall exact details from any earlier
// session. sessions.log_indexed_at marks indexed sessions; each run also picks
// up older sessions that were never indexed.

import type { SupabaseClient } from '@supabase/supabase-js';

import { embedBatch } from '@/lib/rag/embed';
import type { TranscriptEntry } from '@/lib/types/session';
import { entrySpeaker } from './build-session-export';

/** Target excerpt length. Small enough that a search returns a focused moment. */
const EXCERPT_CHARS = 1_500;
/** Rows per insert. */
const INSERT_BATCH_SIZE = 50;
/** Sessions indexed per run, so one session end never runs too long. */
const MAX_SESSIONS_PER_RUN = 5;

export const SESSION_LOG_SOURCE = 'session_log';

/** "Dec 3, 2026" */
export function formatSessionDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Splits a transcript into excerpts of about EXCERPT_CHARS, each starting with
 * the session date and keeping whole lines where possible. A single line longer
 * than the target is split across excerpts.
 */
export function chunkTranscript(entries: TranscriptEntry[], sessionDate: string): string[] {
  const header = `Session of ${sessionDate}:`;
  const budget = EXCERPT_CHARS - header.length - 2;
  const excerpts: string[] = [];
  let lines: string[] = [];
  let size = 0;

  const flush = () => {
    if (lines.length > 0) excerpts.push(`${header}\n\n${lines.join('\n\n')}`);
    lines = [];
    size = 0;
  };

  for (const entry of entries) {
    const content = entry?.content?.trim();
    if (!content) continue;
    let line = `${entrySpeaker(entry)}: ${content}`;

    while (line.length > budget) {
      flush();
      excerpts.push(`${header}\n\n${line.slice(0, budget)}`);
      line = line.slice(budget);
    }
    if (!line) continue;

    const added = (lines.length > 0 ? 2 : 0) + line.length;
    if (size + added > budget) flush();
    lines.push(line);
    size += (lines.length > 1 ? 2 : 0) + line.length;
  }
  flush();
  return excerpts;
}

interface SessionRow {
  id: string;
  started_at: string;
  transcript: unknown;
}

/** Indexes one ended session, replacing anything indexed for it before. */
async function indexSessionLog(
  supabase: SupabaseClient,
  session: SessionRow,
  campaign: { id: string; ownerId: string; gameSystem: string }
): Promise<number> {
  const entries = Array.isArray(session.transcript) ? (session.transcript as TranscriptEntry[]) : [];
  const sessionDate = formatSessionDate(session.started_at);
  const excerpts = chunkTranscript(entries, sessionDate);

  const { error: deleteError } = await supabase
    .from('campaign_embeddings')
    .delete()
    .eq('campaign_id', campaign.id)
    .eq('source_type', SESSION_LOG_SOURCE)
    .eq('session_id', session.id);
  if (deleteError) throw new Error(`Could not clear old excerpts: ${deleteError.message}`);

  for (let i = 0; i < excerpts.length; i += INSERT_BATCH_SIZE) {
    const batch = excerpts.slice(i, i + INSERT_BATCH_SIZE);
    const embeddings = await embedBatch(batch);
    const rows = batch.map((content, j) => ({
      campaign_id: campaign.id,
      // Ties the excerpt to its session: deleting the session deletes it, and
      // an insert after the session was deleted fails instead of orphaning.
      session_id: session.id,
      user_id: campaign.ownerId,
      game_system: campaign.gameSystem,
      content,
      embedding: embeddings[j],
      metadata: {
        source: SESSION_LOG_SOURCE,
        gameSystem: campaign.gameSystem,
        sessionId: session.id,
        sessionDate,
      },
      source_type: SESSION_LOG_SOURCE,
    }));
    const { error } = await supabase.from('campaign_embeddings').insert(rows);
    if (error) throw new Error(`Could not index excerpts: ${error.message}`);
  }

  const { error: markError } = await supabase
    .from('sessions')
    .update({ log_indexed_at: new Date().toISOString() })
    .eq('id', session.id);
  if (markError) throw new Error(`Could not mark session indexed: ${markError.message}`);

  return excerpts.length;
}

/**
 * Indexes this campaign's ended sessions that aren't indexed yet, oldest first,
 * up to MAX_SESSIONS_PER_RUN. Errors are logged per session and never thrown.
 */
export async function indexPendingSessionLogs(
  supabase: SupabaseClient,
  campaign: { id: string; ownerId: string; gameSystem: string }
): Promise<void> {
  const { data: pending, error } = await supabase
    .from('sessions')
    .select('id, started_at, transcript')
    .eq('campaign_id', campaign.id)
    .not('ended_at', 'is', null)
    .is('log_indexed_at', null)
    .order('ended_at', { ascending: true })
    .limit(MAX_SESSIONS_PER_RUN);

  if (error) {
    console.error('[session-log] Could not list sessions to index:', error.message);
    return;
  }

  for (const session of (pending ?? []) as SessionRow[]) {
    try {
      const count = await indexSessionLog(supabase, session, campaign);
      console.info(`[session-log] Indexed ${count} excerpts for session ${session.id}`);
    } catch (err) {
      console.error(`[session-log] Indexing failed for session ${session.id}:`, err);
    }
  }
}
