// lib/mcp/tools/module-canon.ts
// Everything uploaded to Modules & Files is canon for the Game Master: the
// module, extra levels and rooms, and revisions. Two helpers support that:
//
// - fetchMapChangeNotes: uploaded text that speaks to whether the Game Master
//   may add to the module's maps. The Game Master invents doors, rooms and
//   features only when the campaign description or an upload says it may; no
//   special wording such as "house rules" is needed, so the search is by
//   meaning, with a fixed question embedded once per server process.
// - fetchUploadDates: when each upload was added, so excerpts can be dated and
//   the newer of two disagreeing uploads wins for the place they disagree on.

import { embedText } from '@/lib/rag/embed';
import { searchCampaignPriorityContent } from '@/lib/rag/search-campaign-priority';
import { MODULE_BUCKET } from '@/lib/campaigns/module-file-access';
import { createClient } from '@/lib/supabase/server';

const MAP_CHANGE_QUESTION =
  'The Game Master may add new rooms, doors, passages, stairs or features to the module and its maps, ' +
  'or change the established map layout, beyond what the module shows.';

/** How close an upload's text must be to the question to be shown. A starting value; tune after play. */
const MAP_CHANGE_MIN_SIMILARITY = 0.5;
const MAP_CHANGE_MAX_NOTES = 2;

let questionEmbedding: Promise<number[]> | null = null;

function mapChangeQuestionEmbedding(): Promise<number[]> {
  if (!questionEmbedding) {
    questionEmbedding = embedText(MAP_CHANGE_QUESTION).catch((err) => {
      questionEmbedding = null; // try again next turn
      throw err;
    });
  }
  return questionEmbedding;
}

/**
 * Uploaded text (not map readings) that most closely speaks to changing the
 * module's maps, if any is close enough. Empty on any failure.
 */
export async function fetchMapChangeNotes(campaignId: string): Promise<string[]> {
  try {
    const matches = await searchCampaignPriorityContent(MAP_CHANGE_QUESTION, {
      campaignId,
      sourceTypes: ['user_pdf'],
      minSimilarity: MAP_CHANGE_MIN_SIMILARITY,
      matchCount: 6,
      queryEmbedding: await mapChangeQuestionEmbedding(),
    });
    return matches
      .filter((m) => m.metadata?.category !== 'map_layout')
      .slice(0, MAP_CHANGE_MAX_NOTES)
      .map((m) => m.content);
  } catch (err) {
    console.warn('[module-canon] Could not look for map change notes:', err);
    return [];
  }
}

/** Each upload's storage name → when it was added (ISO), for this campaign. Empty on failure. */
export async function fetchUploadDates(userId: string, campaignId: string): Promise<Map<string, string>> {
  try {
    const supabase = await createClient();
    const { data } = await supabase.storage.from(MODULE_BUCKET).list(`${userId}/${campaignId}`, { limit: 1000 });
    return new Map(
      (data ?? [])
        .filter((f) => f.id !== null && typeof f.created_at === 'string')
        .map((f) => [f.name, f.created_at as string])
    );
  } catch {
    return new Map();
  }
}

/** "Dec 5, 2026" */
export function formatUploadDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}
