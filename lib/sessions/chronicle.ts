// lib/sessions/chronicle.ts
// The campaign chronicle: every past session's summary, oldest first, so the
// Game Master always knows the gist of the whole campaign. Exact details from
// those sessions come from the session-log search (index-session-log.ts).

import { createClient } from '@/lib/supabase/server';
import { formatSessionDate } from './index-session-log';
import { isPlaceholderSummary } from './summary-placeholder';

/** About 50 sessions of summaries. Past this, the oldest are left out first. */
const CHRONICLE_BUDGET_CHARS = 200_000;

export interface ChronicleSession {
  started_at: string;
  summary: string | null;
}

/**
 * Formats sessions (oldest first) as dated summaries, skipping placeholders,
 * missing summaries, and any summary for which `exclude` returns true. Keeps
 * the newest summaries when over budget.
 */
export function formatChronicle(
  sessions: ChronicleSession[],
  exclude: (summary: string) => boolean = () => false,
  budget = CHRONICLE_BUDGET_CHARS
): string {
  const entries: string[] = [];
  let size = 0;
  for (let i = sessions.length - 1; i >= 0; i--) {
    const summary = sessions[i].summary?.trim();
    if (!summary || isPlaceholderSummary(summary) || exclude(summary)) continue;
    const entry = `### Session of ${formatSessionDate(sessions[i].started_at)}\n${summary}`;
    const added = (entries.length > 0 ? 2 : 0) + entry.length;
    if (size + added > budget) break;
    entries.push(entry);
    size += added;
  }
  return entries.reverse().join('\n\n');
}

/** All of a campaign's ended sessions with their summaries, oldest first. */
export async function fetchChronicleSessions(campaignId: string): Promise<ChronicleSession[]> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('sessions')
      .select('started_at, summary')
      .eq('campaign_id', campaignId)
      .not('ended_at', 'is', null)
      .not('summary', 'is', null)
      .order('ended_at', { ascending: true });
    if (error) throw error;
    return (data ?? []) as ChronicleSession[];
  } catch (err) {
    console.error('[chronicle] Failed to fetch session summaries:', err);
    return [];
  }
}
