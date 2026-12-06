// components/session/play-maps.ts
// The campaign's maps as used in play, and the party's saved position on
// them, loaded in the browser (RLS-scoped). Shared by the session's Location
// panel and its fog-of-war map so both read the same maps the same way. The
// maps listed are the ones used in play, with the owner's add/replace/separate
// choices applied (lib/rag/map-links.ts).

import { createClient } from '@/lib/supabase/client';
import {
  resolvePlayMaps,
  scannedMapFromMetadata,
  uploadedAtOf,
  type MapLinks,
  type PlayMap,
  type ScannedMap,
} from '@/lib/rag/map-links';

export interface SavedPosition {
  mapLabel: string;
  /** The scanned map's own label, when it differs from mapLabel. */
  sourceLabel?: string;
  roomKey: string;
  fileName: string;
  pageNumber: number;
  /** In an unnumbered spot (entrance, corridor, junction) beside the room, not inside it. */
  beside?: boolean;
  /** The Game Master's name for that spot, e.g. "corridor south of Room 14". */
  spot?: string;
}

interface ScanRow {
  file_name: string;
  created_at: string;
  map_links?: unknown;
}

export async function loadPlayMaps(
  campaignId: string
): Promise<{ maps: PlayMap[]; position: SavedPosition | null }> {
  const supabase = createClient();
  const [{ data: overviewRows }, { data: campaign }, scansWithLinks] = await Promise.all([
    supabase
      .from('campaign_embeddings')
      .select('metadata')
      .eq('campaign_id', campaignId)
      .eq('source_type', 'user_pdf')
      .eq('metadata->>category', 'map_layout')
      .eq('metadata->>mapOverview', 'true'),
    supabase.from('campaigns').select('current_map_position').eq('id', campaignId).maybeSingle(),
    supabase
      .from('module_map_scans')
      .select('file_name, created_at, map_links')
      .eq('campaign_id', campaignId),
  ]);
  // Before the map_links column exists: every map on its own.
  const scans = (
    scansWithLinks.error
      ? (
          await supabase
            .from('module_map_scans')
            .select('file_name, created_at')
            .eq('campaign_id', campaignId)
        ).data
      : scansWithLinks.data
  ) as ScanRow[] | null;

  const uploadedAt = new Map((scans ?? []).map((r) => [r.file_name, r.created_at]));
  const links: Record<string, MapLinks> = {};
  for (const r of scans ?? []) {
    if (typeof r.map_links === 'object' && r.map_links !== null)
      links[r.file_name] = r.map_links as MapLinks;
  }
  const scanned = ((overviewRows ?? []) as { metadata: Record<string, unknown> }[])
    .map(({ metadata }) => {
      const fileName = String(metadata.title);
      return scannedMapFromMetadata(
        metadata,
        uploadedAtOf(fileName, uploadedAt.get(fileName) ?? new Date(0).toISOString())
      );
    })
    .filter((m): m is ScannedMap => m !== null);

  const saved = campaign?.current_map_position as SavedPosition | null | undefined;
  return {
    maps: resolvePlayMaps(scanned, links).playMaps,
    position:
      saved && typeof saved.mapLabel === 'string' && typeof saved.roomKey === 'string'
        ? saved
        : null,
  };
}
