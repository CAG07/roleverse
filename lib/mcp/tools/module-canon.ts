// lib/mcp/tools/module-canon.ts
// Everything uploaded to Modules & Files is canon for the Game Master: the
// module, extra levels and rooms, and revisions. Two helpers support that:
//
// - fetchMapChangeNotes: uploaded text that speaks to whether the Game Master
//   may add to the module's maps. The Game Master invents doors, rooms and
//   features only when the campaign description or an upload says it may; no
//   special wording such as "house rules" is needed, so the search is by
//   meaning, with a fixed question embedded once per server process.
// - uploadDateOf: when an upload was added (from its storage name), so
//   excerpts can be dated and the newer of two disagreeing uploads wins for
//   the place they disagree on.

import { embedText } from '@/lib/rag/embed';
import { uploadedAtOf } from '@/lib/rag/map-links';
import { searchCampaignPriorityContent, type CampaignPriorityMatch } from '@/lib/rag/search-campaign-priority';

const MAP_CHANGE_QUESTION =
  'The Game Master may add new rooms, doors, passages, stairs or features to the module and its maps, ' +
  'or change the established map layout, beyond what the module shows.';

/**
 * How close an upload's text must be to the question to be shown. A deliberate,
 * owner-approved exception to the project's 0.3 match threshold, for this one
 * per-turn search only: at 0.3 a fixed question about rooms and doors matches
 * ordinary room descriptions every turn, under a heading the Game Master is
 * told to follow. The shared 0.3 default and the match function are unchanged.
 * A starting value; tune after play.
 */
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
 * module's maps, if any is close enough, with its upload details kept for
 * dating. Empty on any failure.
 */
export async function fetchMapChangeNotes(campaignId: string): Promise<CampaignPriorityMatch[]> {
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
      .slice(0, MAP_CHANGE_MAX_NOTES);
  } catch (err) {
    console.warn('[module-canon] Could not look for map change notes:', err);
    return [];
  }
}

/** When an upload was added (ISO), from its storage name; null when the name has no upload time. */
export function uploadDateOf(fileName: string): string | null {
  return uploadedAtOf(fileName, '') || null;
}

/** "Dec 5, 2026" */
export function formatUploadDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}
