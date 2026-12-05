'use client';

// The owner's choice for each map in one upload whose name matches a map in
// another upload: add to it, replace it, or keep it separate under its own
// name (lib/rag/map-links.ts). Nothing is merged or replaced until the owner
// chooses; a suggestion from the room numbers the two share is shown. Choices
// are saved on the file's map scan (module_map_scans.map_links) and can be
// changed or cleared at any time.

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import {
  displayFileName,
  findLink,
  findMap,
  mapLinkKey,
  normalizeMapLabel,
  sameMap,
  sharedRoomCount,
  suggestLink,
  type MapConflict,
  type MapLink,
  type MapLinkMode,
  type MapLinks,
  type MapRef,
  type ScannedMap,
} from '@/lib/rag/map-links';
import styles from './MapLinkChoices.module.css';

export interface MapChoiceData {
  scanned: ScannedMap[];
  links: Record<string, MapLinks>;
  conflicts: MapConflict[];
}

interface MapLinkChoicesProps {
  campaignId: string;
  fileName: string;
  data: MapChoiceData;
  /** Called after a choice is saved, to reload the data. */
  onChanged: () => void;
}

interface ChoiceItem {
  map: ScannedMap;
  /** The older same-named map this one could add to or replace, if there is one. */
  other: ScannedMap | null;
  link: MapLink | undefined;
  /** The key the choice is saved under (may differ from this map's current label). */
  linkKey: string | undefined;
  conflict: MapConflict | undefined;
}

const MODE_LABELS: Record<MapLinkMode, string> = {
  add: 'Add to that map (an extra section of the same level)',
  replace: 'Replace that map (a redrawn copy of the same level)',
  separate: 'Keep as a separate map',
};

/** Attempts at a choice save before giving up, when other saves keep changing the row. */
const SAVE_ATTEMPTS = 4;

/**
 * Saves one map's choice (or clears it with null) without touching the file's
 * other choices: reads the current choices, changes only this map's key, and
 * writes only if the row hasn't changed since it was read, trying again if it
 * has (another tab saving, or the scan saving progress).
 */
async function saveMapLink(
  campaignId: string,
  fileName: string,
  key: string,
  link: MapLink | null,
  /** The key the choice was saved under before, when the map's title has since been read differently. */
  oldKey?: string
): Promise<boolean> {
  const supabase = createClient();
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const { data: row, error: readError } = await supabase
      .from('module_map_scans')
      .select('map_links, updated_at')
      .eq('campaign_id', campaignId)
      .eq('file_name', fileName)
      .maybeSingle();
    if (readError || !row) return false;
    const current = (row.map_links ?? {}) as MapLinks;
    const next: MapLinks = { ...current };
    if (oldKey && oldKey !== key) delete next[oldKey];
    if (link) next[key] = link;
    else delete next[key];
    const { data: written, error: writeError } = await supabase
      .from('module_map_scans')
      // A new updated_at, so a save racing this one sees the row changed.
      .update({ map_links: next, updated_at: new Date().toISOString() })
      .eq('campaign_id', campaignId)
      .eq('file_name', fileName)
      .eq('updated_at', row.updated_at)
      .select('file_name');
    if (writeError) return false;
    if ((written ?? []).length > 0) return true;
  }
  return false;
}

function describeLink(link: MapLink, otherFile: string | null): string {
  if (link.mode === 'separate') return `Kept as a separate map named “${link.name || 'unnamed'}”.`;
  if (!otherFile) return 'The map it was linked to is no longer uploaded, so it is used on its own.';
  return link.mode === 'add'
    ? `Added to the map of the same name in ${otherFile}.`
    : `Replaces the map of the same name in ${otherFile}, which is hidden in play but not deleted.`;
}

/**
 * Saved choices of this file that no longer match any of its maps (a re-read
 * named a map too differently to be recognised), so the owner can remove them.
 */
function orphanChoices(fileName: string, data: MapChoiceData): { key: string; label: string }[] {
  const fileLinks = data.links[fileName] ?? {};
  const used = new Set(
    data.scanned
      .filter((m) => m.fileName === fileName)
      .map((m) => findLink(fileLinks, m.pageNumber, m.mapLabel)?.key)
      .filter((k): k is string => !!k)
  );
  return Object.keys(fileLinks)
    .filter((key) => !used.has(key))
    .map((key) => ({ key, label: key.slice(key.indexOf('|') + 1) }));
}

/** This file's maps that clash with, or are linked to, a map in another upload. */
function choiceItems(fileName: string, data: MapChoiceData): ChoiceItem[] {
  const fileLinks = data.links[fileName] ?? {};
  return data.scanned
    .filter((m) => m.fileName === fileName)
    .map((map): ChoiceItem => {
      const found = findLink(fileLinks, map.pageNumber, map.mapLabel);
      const link = found?.link;
      const conflict = data.conflicts.find((c) => sameMap(c.map, map));
      const linkedTarget = link?.target ? findMap(data.scanned, link.target as MapRef) : undefined;
      const sameName = data.scanned
        .filter(
          (m) =>
            m.fileName !== fileName &&
            normalizeMapLabel(m.mapLabel) === normalizeMapLabel(map.mapLabel) &&
            m.uploadedAt <= map.uploadedAt
        )
        .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt));
      const other =
        linkedTarget ?? (conflict ? data.scanned.find((m) => sameMap(m, conflict.other)) : undefined) ?? sameName[0];
      return { map, other: other ?? null, link, linkKey: found?.key, conflict };
    })
    .filter((item) => item.link || item.conflict);
}

function ChoiceForm({
  item,
  saving,
  onSave,
  onCancel,
}: {
  item: ChoiceItem;
  saving: boolean;
  onSave: (link: MapLink | null) => void;
  onCancel: (() => void) | null;
}) {
  const suggestion = item.other ? suggestLink(item.map.roomKeys, item.other.roomKeys) : 'add';
  const [mode, setMode] = useState<MapLinkMode>(item.link?.mode ?? (item.other ? suggestion : 'separate'));
  const [name, setName] = useState(item.link?.name ?? `${item.map.mapLabel} (${displayFileName(item.map.fileName)})`);
  const modes: MapLinkMode[] = item.other ? ['add', 'replace', 'separate'] : ['separate'];

  const submit = () => {
    if (mode === 'separate') {
      if (!name.trim()) return;
      onSave({ mode, target: null, name: name.trim() });
    } else if (item.other) {
      const { fileName, pageNumber, mapLabel } = item.other;
      onSave({ mode, target: { fileName, pageNumber, mapLabel } });
    }
  };

  return (
    <div className={styles.form}>
      {modes.map((m) => (
        <label key={m} className={styles.option}>
          <input
            type="radio"
            name={`map-choice-${item.map.fileName}-${item.map.pageNumber}-${item.map.mapLabel}`}
            checked={mode === m}
            onChange={() => setMode(m)}
          />
          <span>
            {MODE_LABELS[m]}
            {item.other && m === suggestion && <span className={styles.suggested}> (suggested)</span>}
          </span>
        </label>
      ))}
      {mode === 'separate' && (
        <label className={styles.nameField}>
          <span className={styles.nameLabel}>Map name</span>
          <input className={styles.nameInput} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      )}
      <div className={styles.actions}>
        <button type="button" className={styles.btnSave} disabled={saving} onClick={submit}>
          Save choice
        </button>
        {item.link && (
          <button type="button" className={styles.btnPlain} disabled={saving} onClick={() => onSave(null)}>
            Clear choice
          </button>
        )}
        {onCancel && (
          <button type="button" className={styles.btnPlain} disabled={saving} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

export default function MapLinkChoices({ campaignId, fileName, data, onChanged }: MapLinkChoicesProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const items = choiceItems(fileName, data);
  const orphans = orphanChoices(fileName, data);
  if (items.length === 0 && orphans.length === 0) return null;

  const write = async (key: string, link: MapLink | null, oldKey?: string) => {
    setSaving(true);
    setError('');
    const saved = await saveMapLink(campaignId, fileName, key, link, oldKey);
    setSaving(false);
    if (!saved) {
      setError('Could not save the choice. Please try again.');
      return;
    }
    setEditing(null);
    onChanged();
  };
  // Saved under the map's current title, replacing any key from an earlier reading of it.
  const save = (item: ChoiceItem, link: MapLink | null) =>
    write(mapLinkKey(item.map.pageNumber, item.map.mapLabel), link, item.linkKey);

  return (
    <div className={styles.choices}>
      {orphans.map((orphan) => (
        <div key={orphan.key} className={styles.item}>
          <p className={styles.text}>
            A saved choice for “{orphan.label}” no longer matches a map in this file, so it isn&apos;t used.
          </p>
          <button type="button" className={styles.btnPlain} disabled={saving} onClick={() => void write(orphan.key, null)}>
            Remove
          </button>
        </div>
      ))}
      {items.map((item) => {
        const id = mapLinkKey(item.map.pageNumber, item.map.mapLabel);
        const otherFile = item.other ? displayFileName(item.other.fileName) : null;
        return (
          <div key={id} className={styles.item}>
            {item.link ? (
              <>
                <p className={styles.text}>
                  <strong>{item.map.mapLabel}</strong>: {describeLink(item.link, item.link.mode === 'separate' ? null : otherFile)}
                </p>
                {editing === id ? (
                  <ChoiceForm item={item} saving={saving} onSave={(l) => void save(item, l)} onCancel={() => setEditing(null)} />
                ) : (
                  <button type="button" className={styles.btnPlain} onClick={() => setEditing(id)}>
                    Change
                  </button>
                )}
              </>
            ) : (
              item.conflict && (
                <>
                  <p className={styles.text}>
                    <strong>{item.map.mapLabel}</strong> has the same name as a map in {otherFile}. They share{' '}
                    {sharedRoomCount(item.map.roomKeys, item.other?.roomKeys ?? [])} of its{' '}
                    {item.conflict.otherRooms} room numbers. Until you choose, it is used as a separate map named “
                    {item.conflict.interimLabel}”, and the other map is unchanged.
                  </p>
                  <ChoiceForm item={item} saving={saving} onSave={(l) => void save(item, l)} onCancel={null} />
                </>
              )
            )}
          </div>
        );
      })}
      {error && <p className={styles.error}>{error}</p>}
    </div>
  );
}
