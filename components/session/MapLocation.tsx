'use client';

// The party's place on the uploaded module's maps (campaigns.current_map_position),
// shown under Party Status so a wrong level or room is easy to spot. The Game
// Master sets it when the party moves (lib/mcp/tools/update-location.ts); the
// player can correct it here by picking the map and room (and whether the party
// is inside the room or beside it, in an entrance or corridor), and the Game
// Master follows the saved position from its next reply. Hidden for campaigns
// whose uploads have no maps. The maps listed are the ones used in play, with
// the owner's add/replace/separate choices applied (lib/rag/map-links.ts).

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import {
  playMapOfPosition,
  resolvePlayMaps,
  scannedMapFromMetadata,
  sourceWithRoom,
  uploadedAtOf,
  type MapLinks,
  type PlayMap,
  type ScannedMap,
} from '@/lib/rag/map-links';
import styles from './MapLocation.module.css';

type KnownMap = PlayMap;

interface SavedPosition {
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

function describePosition(position: SavedPosition, mapLabel: string): string {
  if (!position.beside) return `${mapLabel} · Room ${position.roomKey}`;
  const spot = position.spot ? ` (${position.spot})` : '';
  return `${mapLabel} · Beside Room ${position.roomKey}${spot}`;
}

interface MapLocationProps {
  campaignId: string;
  /** Changes after each Game Master reply, so a move made during the reply shows up. */
  refreshKey: number;
}

/** Play map names are unique, so the name identifies the map. */
function mapId(map: Pick<KnownMap, 'mapLabel'>): string {
  return map.mapLabel;
}

type ScanRow = { file_name: string; created_at: string; map_links?: unknown };

export default function MapLocation({ campaignId, refreshKey }: MapLocationProps) {
  const [maps, setMaps] = useState<KnownMap[]>([]);
  const [position, setPosition] = useState<SavedPosition | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftMap, setDraftMap] = useState('');
  const [draftRoom, setDraftRoom] = useState('');
  const [draftBeside, setDraftBeside] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function load() {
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
        supabase.from('module_map_scans').select('file_name, created_at, map_links').eq('campaign_id', campaignId),
      ]);
      // Before the map_links column exists: every map on its own.
      const scans = (
        scansWithLinks.error
          ? (await supabase.from('module_map_scans').select('file_name, created_at').eq('campaign_id', campaignId)).data
          : scansWithLinks.data
      ) as ScanRow[] | null;
      if (cancelled) return;

      const uploadedAt = new Map((scans ?? []).map((r) => [r.file_name, r.created_at]));
      const links: Record<string, MapLinks> = {};
      for (const r of scans ?? []) {
        if (typeof r.map_links === 'object' && r.map_links !== null) links[r.file_name] = r.map_links as MapLinks;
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
      setMaps(resolvePlayMaps(scanned, links).playMaps);

      const saved = campaign?.current_map_position as SavedPosition | null | undefined;
      setPosition(saved && typeof saved.mapLabel === 'string' && typeof saved.roomKey === 'string' ? saved : null);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [campaignId, refreshKey]);

  if (maps.length === 0) return null;

  const positionMap = position ? (playMapOfPosition(maps, position) ?? undefined) : undefined;

  const startEditing = () => {
    const current = positionMap;
    const map = current ?? maps[0];
    setDraftMap(mapId(map));
    setDraftRoom(current ? position!.roomKey : (map.roomKeys[0] ?? ''));
    setDraftBeside(current ? position!.beside === true : false);
    setError('');
    setEditing(true);
  };

  const save = async (next: SavedPosition | null) => {
    setSaving(true);
    setError('');
    const value = next ? { ...next, updatedAt: new Date().toISOString() } : null;
    const { error: saveError } = await createClient()
      .from('campaigns')
      .update({ current_map_position: value })
      .eq('id', campaignId);
    setSaving(false);
    if (saveError) {
      setError('Could not save the location. Please try again.');
      return;
    }
    setPosition(next);
    setEditing(false);
  };

  const selectedMap = maps.find((m) => mapId(m) === draftMap);

  // Saving the same spot unchanged keeps the Game Master's name for it; any
  // change drops the name, since it would no longer describe where the party is.
  const draftPosition = (map: KnownMap): SavedPosition => {
    const unchanged =
      !!position &&
      !!positionMap &&
      mapId(positionMap) === mapId(map) &&
      position.roomKey === draftRoom &&
      position.beside === true &&
      draftBeside;
    // The room's own sheet: the newest upload of this map that has the room.
    const source = sourceWithRoom(map, draftRoom) ?? map.sources[map.sources.length - 1];
    return {
      mapLabel: map.mapLabel,
      ...(source.mapLabel !== map.mapLabel ? { sourceLabel: source.mapLabel } : {}),
      roomKey: draftRoom,
      fileName: source.fileName,
      pageNumber: source.pageNumber,
      ...(draftBeside ? { beside: true } : {}),
      ...(unchanged && position?.spot ? { spot: position.spot } : {}),
    };
  };

  return (
    <div className={styles.mapLocation}>
      <div className={styles.sectionLabel}>Location</div>
      {!editing ? (
        <div className={styles.summaryRow}>
          <span className={styles.summary}>
            {position ? describePosition(position, positionMap?.mapLabel ?? position.mapLabel) : 'Not in a mapped room'}
          </span>
          <button type="button" className={styles.btnChange} onClick={startEditing}>
            Change
          </button>
        </div>
      ) : (
        <div className={styles.editor}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Map</span>
            <select
              className={styles.select}
              value={draftMap}
              onChange={(e) => {
                setDraftMap(e.target.value);
                const map = maps.find((m) => mapId(m) === e.target.value);
                setDraftRoom(map?.roomKeys[0] ?? '');
              }}
            >
              {maps.map((m) => (
                <option key={mapId(m)} value={mapId(m)}>
                  {m.mapLabel}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Room</span>
            <select className={styles.select} value={draftRoom} onChange={(e) => setDraftRoom(e.target.value)}>
              {(selectedMap?.roomKeys ?? []).map((key) => (
                <option key={key} value={key}>
                  Room {key}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.checkField}>
            <input type="checkbox" checked={draftBeside} onChange={(e) => setDraftBeside(e.target.checked)} />
            <span>Beside the room (an entrance or corridor), not inside it</span>
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.btnSave}
              disabled={saving || !selectedMap || !draftRoom}
              onClick={() => selectedMap && void save(draftPosition(selectedMap))}
            >
              Save
            </button>
            <button type="button" className={styles.btnPlain} disabled={saving} onClick={() => void save(null)}>
              Not in a mapped room
            </button>
            <button type="button" className={styles.btnPlain} disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
          {error && <p className={styles.error}>{error}</p>}
        </div>
      )}
    </div>
  );
}
