'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { createClient } from '@/lib/supabase/client';
import { assertWithinQuota, getUsedBytes } from '@/lib/storage/check-quota';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { MAP_SCAN_VERSION } from '@/lib/rag/map-scan-version';
import { pagesWithMaps, scanCanRetry } from '@/lib/rag/map-scans';
import {
  IMAGE_MAP_EXTENSIONS,
  IMAGE_MAP_MIME_TYPES,
  hasMapsToRead,
  isImageMapFile,
  mapNameFromFile,
} from '@/lib/rag/module-file-types';
import {
  resolvePlayMaps,
  scannedMapFromMetadata,
  uploadedAtOf,
  type MapLinks,
  type ScannedMap,
} from '@/lib/rag/map-links';
import MapLinkChoices, { type MapChoiceData } from './MapLinkChoices';
import styles from './CampaignFilesPanel.module.css';

const FILE_MAX_BYTES = 50 * 1024 * 1024; // 50MB per file (Supabase Free plan per-upload cap)
const CAMPAIGN_QUOTA_BYTES = 100 * 1024 * 1024; // 100MB per campaign
const BUCKET = 'campaign-pdfs';
/** Storage lists 100 files by default; this is the most one campaign's folder is listed up to. */
const STORAGE_LIST_LIMIT = 1000;
const ACCEPTED_EXTENSIONS = ['.pdf', '.txt', '.md', ...IMAGE_MAP_EXTENSIONS];
const ACCEPTED_MIME_TYPES = [
  'application/pdf',
  'text/plain',
  'text/markdown',
  ...IMAGE_MAP_MIME_TYPES,
];

type IndexStatus = 'indexing' | 'indexed' | 'error';

interface FileEntry {
  /** Storage object name within the campaign's folder (timestamp-prefixed) — also
   *  the key used to match indexed chunks back to this file (metadata.title). */
  name: string;
  /** Original filename with the uniqueness prefix stripped, for display. */
  displayName: string;
  sizeBytes: number;
  indexStatus: IndexStatus;
  indexError?: string;
  /** Progress or result of the map reading that follows text indexing (PDFs and map images). */
  mapStatus?: string;
  readingMaps?: boolean;
  /** The map scan failed or left a page unread: show "Try again". */
  canRetry?: boolean;
  /** Why the page typed into "Add a map page" couldn't be added. */
  addPageError?: string;
}

interface MapPageResult {
  pageNumber: number;
  mapsFound: number;
  truncated: boolean;
  read: boolean;
}

/** Saved progress of one file's map reading (GET/POST .../modules/maps, lib/rag/map-scans.ts). */
interface MapScan {
  fileName: string;
  status: 'finding' | 'reading' | 'done' | 'failed';
  mapPages: number[];
  pageResults: MapPageResult[];
  error: string | null;
  busy: boolean;
  version: number;
  createdAt: string;
  mapLinks: MapLinks;
}

/** How long to wait before checking again while another tab or request is reading. */
const BUSY_RETRY_MS = 10_000;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Final status line after every map page has been read; a PDF's names the pages. */
function describeMapResults(results: MapPageResult[], namePages: boolean): string {
  const maps = results.reduce((sum, r) => sum + r.mapsFound, 0);
  const pages = namePages ? pagesWithMaps(results) : [];
  const where =
    pages.length === 0 ? '' : ` (${pages.length === 1 ? 'page' : 'pages'} ${pages.join(', ')})`;
  const parts = [`${plural(maps, 'map')} read${where}`];
  const unreadable = results.filter((r) => !r.read).map((r) => r.pageNumber);
  if (unreadable.length > 0) parts.push(`could not read page ${unreadable.join(', ')}`);
  const truncated = results.filter((r) => r.truncated).map((r) => r.pageNumber);
  if (truncated.length > 0) parts.push(`page ${truncated.join(', ')} may be missing rooms`);
  return parts.join('; ');
}

/** Which map page the scan is reading. */
function describeReading(scan: MapScan): string {
  const total = scan.mapPages.length;
  if (total === 1) return 'Reading the map…';
  return `Reading map page ${Math.min(scan.pageResults.length + 1, total)} of ${total}…`;
}

function describeScan(scan: MapScan): string {
  switch (scan.status) {
    case 'finding':
      return 'Looking for maps…';
    case 'reading':
      return describeReading(scan);
    case 'failed':
      return scan.error ?? 'Failed to read maps.';
    case 'done':
      return scan.mapPages.length === 0
        ? 'No maps found'
        : describeMapResults(scan.pageResults, !isImageMapFile(scan.fileName));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Removes a file's index: its text, maps, map scan progress and map images
 * (DELETE .../modules/ingest). True when it was removed.
 */
async function removeFileIndex(campaignId: string, fileName: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/campaigns/${campaignId}/modules/ingest`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The one-time upgrade of a file indexed before chunks recorded their order
 * (PUT .../modules/ingest): text only, no daily limit used, and the old text
 * stays until the new is all in. False when it couldn't be done this time.
 */
async function upgradeTextIndex(campaignId: string, fileName: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/campaigns/${campaignId}/modules/ingest`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName }),
    });
    return res.ok || res.status === 409; // 409: already up to date
  } catch {
    return false;
  }
}

async function fetchMapScans(campaignId: string): Promise<MapScan[]> {
  const res = await fetch(`/api/campaigns/${campaignId}/modules/maps`);
  if (!res.ok) throw new Error('Failed to load map reading progress.');
  return ((await res.json()) as { scans: MapScan[] }).scans;
}

async function errorFrom(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return new Error(body.error ?? fallback);
}

/**
 * Reads a file's maps one page per request, from its saved progress. restart
 * starts over (after upload, after a map-reading improvement, or "Try again");
 * the server refuses to restart a current, clean scan, and that ends quietly.
 * Otherwise an unfinished scan continues where it stopped. While another tab
 * or request holds the scan, it waits and checks again, so a page is never
 * read twice at once. Keeps going after the panel unmounts (in-app
 * navigation); a closed tab resumes on the next visit instead.
 */
async function runMapScan(
  campaignId: string,
  fileName: string,
  restart: boolean,
  update: (changes: Partial<FileEntry>) => void
): Promise<void> {
  const url = `/api/campaigns/${campaignId}/modules/maps`;
  const request = (method: 'PUT' | 'POST') =>
    fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName }),
    });
  const loadScan = async () =>
    (await fetchMapScans(campaignId)).find((s) => s.fileName === fileName) ?? null;

  update({ readingMaps: true, canRetry: false, mapStatus: 'Looking for maps…' });
  try {
    let startOver = restart;
    // Continuing: start from the saved progress.
    let scan: MapScan | null = restart ? null : await loadScan();
    for (;;) {
      if (startOver) {
        startOver = false;
        const res = await request('PUT');
        if (res.status === 409) {
          // Already up to date: nothing to read. Otherwise another request is reading.
          const body = (await res.json().catch(() => ({}))) as { upToDate?: boolean };
          if (!body.upToDate) await sleep(BUSY_RETRY_MS);
        } else if (!res.ok) throw await errorFrom(res, 'Failed to look for maps.');
        scan = await loadScan();
        continue;
      }
      if (!scan) break;
      update({ mapStatus: describeScan(scan) });

      if (scan.busy) {
        await sleep(BUSY_RETRY_MS);
        scan = await loadScan();
      } else if (scan.status === 'finding') {
        // The page check was interrupted: run it again.
        startOver = true;
      } else if (scan.status === 'reading') {
        const res = await request('POST');
        if (res.status === 409) {
          await sleep(BUSY_RETRY_MS);
          scan = await loadScan();
        } else if (!res.ok) {
          throw await errorFrom(res, 'Failed to read map page.');
        } else {
          scan = ((await res.json()) as { scan: MapScan }).scan;
        }
      } else {
        break;
      }
    }
    update({
      readingMaps: false,
      mapStatus: scan ? describeScan(scan) : undefined,
      canRetry: scan ? scanCanRetry(scan) : false,
    });
  } catch (err) {
    update({
      readingMaps: false,
      canRetry: true,
      mapStatus: err instanceof Error ? err.message : 'Failed to read maps.',
    });
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Storage object names must be unique within a folder — prefix with a timestamp
// rather than prompting the player to resolve a collision.
function toStorageName(originalName: string): string {
  return `${Date.now()}-${originalName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
}

function toDisplayName(storageName: string): string {
  return storageName.replace(/^\d+-/, '');
}

/** Every scanned map, the owner's map choices, and the same-name clashes waiting for a choice. */
async function loadMapChoiceData(campaignId: string, scans: MapScan[]): Promise<MapChoiceData> {
  const { data } = await createClient()
    .from('campaign_embeddings')
    .select('metadata')
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>category', 'map_layout')
    .eq('metadata->>mapOverview', 'true');
  const uploadedAt = new Map(scans.map((s) => [s.fileName, s.createdAt]));
  const links = Object.fromEntries(scans.map((s) => [s.fileName, s.mapLinks ?? {}]));
  const scanned = ((data ?? []) as { metadata: Record<string, unknown> }[])
    .map(({ metadata }) => {
      const fileName = String(metadata.title);
      return scannedMapFromMetadata(
        metadata,
        uploadedAtOf(fileName, uploadedAt.get(fileName) ?? new Date(0).toISOString())
      );
    })
    .filter((m): m is ScannedMap => m !== null);
  return { scanned, links, conflicts: resolvePlayMaps(scanned, links).conflicts };
}

export default function CampaignFilesPanel({ campaignId }: { campaignId: string }) {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [folderPath, setFolderPath] = useState<string | null>(null);
  /** Total bytes already used in this campaign's folder — shown as a live
   * quota indicator so a player can see how much room is left before picking
   * a file, rather than only finding out when an upload is rejected. */
  const [usedBytes, setUsedBytes] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<FileEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** Files whose map reading this panel is already driving (guards double starts). */
  const scansInProgress = useRef(new Set<string>());
  /** The page number typed into each PDF's "Add a map page" box. */
  const [pageInputs, setPageInputs] = useState<Record<string, string>>({});
  /** Files whose one-time text-index upgrade this panel is running (guards double starts). */
  const upgradesInProgress = useRef(new Set<string>());
  /** Same-name map choices (MapLinkChoices); reloaded after each scan and each saved choice. */
  const [mapChoices, setMapChoices] = useState<MapChoiceData | null>(null);
  /** A map image picked for upload, waiting for its map name. */
  const [pendingImage, setPendingImage] = useState<{ file: File; mapName: string } | null>(null);

  const refreshMapChoices = async () => {
    const scans = await fetchMapScans(campaignId).catch(() => null);
    if (scans) setMapChoices(await loadMapChoiceData(campaignId, scans).catch(() => null));
  };

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user || cancelled) return;

      const path = `${user.id}/${campaignId}`;
      if (!cancelled) setFolderPath(path);

      const [
        { data: listData, error: listError },
        { data: indexedRows, error: indexedError },
        used,
      ] = await Promise.all(
        [
          supabase.storage.from(BUCKET).list(path, { limit: STORAGE_LIST_LIMIT }),
          // Selects only the title path out of metadata (not the full JSONB blob per
          // chunk) to keep payload down — still one row per chunk rather than per file,
          // since PostgREST has no lightweight DISTINCT here. A dedicated index-status
          // table/RPC would be the real fix if this proves slow with large modules.
          supabase
            .from('campaign_embeddings')
            .select(
              'title:metadata->>title, textVersion:metadata->>textVersion, category:metadata->>category'
            )
            .eq('campaign_id', campaignId)
            .eq('source_type', 'user_pdf'),
          getUsedBytes(supabase, BUCKET, path),
        ]
      );
      if (cancelled) return;
      setUsedBytes(used);

      type IndexedRow = {
        title: string | null;
        textVersion: string | null;
        category: string | null;
      };
      const rows = (indexedRows ?? []) as IndexedRow[];
      const indexedNames = new Set(
        rows.map((r) => r.title).filter((title): title is string => !!title)
      );
      // Text read an older way (no textVersion: before chunk order and room
      // labels put back in place): read once more, so room entries are whole
      // and in order. Text only; maps aren't read again. Any such row left (a
      // run cut short) asks again; the server decides.
      const needsReindex = new Set(
        rows
          .filter((r) => r.title && r.category !== 'map_layout' && r.textVersion === null)
          .map((r) => r.title as string)
      );

      if (listError) {
        setError(listError.message);
        setLoading(false);
        return;
      }

      const loaded: FileEntry[] = (listData ?? [])
        .filter((f) => f.id !== null) // exclude the placeholder row for empty folders
        .map((f) => ({
          name: f.name,
          displayName: toDisplayName(f.name),
          sizeBytes: (f.metadata?.size as number | undefined) ?? 0,
          // A file already in Storage that isn't yet indexed means an earlier
          // auto-index attempt never completed (e.g. tab closed mid-request) —
          // surface it as a retryable error rather than silently unindexed.
          // A map image has no text to index.
          indexStatus:
            indexedNames.has(f.name) || isImageMapFile(f.name)
              ? ('indexed' as const)
              : ('error' as const),
          indexError:
            indexedNames.has(f.name) || isImageMapFile(f.name) ? undefined : 'Not indexed yet.',
        }));
      setFiles(loaded);
      setLoading(false);

      // Text and maps whose file is no longer uploaded (a delete whose
      // cleanup didn't finish) would still reach the Game Master's searches:
      // remove them. Only when both lists loaded in full, so a file is never
      // taken for deleted because a list was cut short.
      const listComplete = (listData ?? []).length < STORAGE_LIST_LIMIT;
      if (!indexedError && listComplete) {
        const uploaded = new Set(loaded.map((f) => f.name));
        for (const title of indexedNames) {
          if (cancelled) return;
          if (!uploaded.has(title)) await removeFileIndex(campaignId, title);
        }
      }

      // One file at a time, once per file. On failure the old text is still in
      // place (the server swaps only once the new text is all in), so the file
      // keeps working and is tried again on a later visit.
      for (const f of loaded) {
        if (cancelled) return;
        if (!needsReindex.has(f.name) || upgradesInProgress.current.has(f.name)) continue;
        upgradesInProgress.current.add(f.name);
        setFiles((prev) =>
          prev.map((p) => (p.name === f.name ? { ...p, indexStatus: 'indexing' } : p))
        );
        const ok = await upgradeTextIndex(campaignId, f.name);
        upgradesInProgress.current.delete(f.name);
        setFiles((prev) =>
          prev.map((p) => (p.name === f.name ? { ...p, indexStatus: 'indexed' } : p))
        );
        if (!ok) break;
      }

      // Map reading with no clicks, once per file: show each file's saved
      // result, continue any scan that was interrupted, and read a file that
      // was never read or was read by an older version of map reading (one
      // re-read per map-reading improvement). A current, clean scan is never
      // restarted (the server refuses too), so opening the panel costs
      // nothing. One file at a time.
      const scans = await fetchMapScans(campaignId).catch(() => null);
      if (!scans || cancelled) return;
      const choices = await loadMapChoiceData(campaignId, scans).catch(() => null);
      if (cancelled) return;
      setMapChoices(choices);
      const byFile = new Map(scans.map((scan) => [scan.fileName, scan]));
      const toRun: { name: string; restart: boolean }[] = [];
      for (const f of loaded) {
        if (!hasMapsToRead(f.name) || f.indexStatus !== 'indexed') continue;
        const scan = byFile.get(f.name);
        if (!scan || (scan.version < MAP_SCAN_VERSION && !scan.busy)) {
          toRun.push({ name: f.name, restart: true });
        } else if (scan.status === 'finding' || scan.status === 'reading') {
          toRun.push({ name: f.name, restart: false });
        } else {
          const mapStatus = describeScan(scan);
          const canRetry = scanCanRetry(scan);
          setFiles((prev) =>
            prev.map((p) => (p.name === f.name ? { ...p, mapStatus, canRetry } : p))
          );
        }
      }
      for (const { name, restart } of toRun) {
        if (cancelled) return;
        if (scansInProgress.current.has(name)) continue;
        scansInProgress.current.add(name);
        await runMapScan(campaignId, name, restart, (changes) =>
          setFiles((prev) => prev.map((p) => (p.name === name ? { ...p, ...changes } : p)))
        );
        scansInProgress.current.delete(name);
        if (cancelled) return;
        const after = await fetchMapScans(campaignId).catch(() => null);
        if (after && !cancelled)
          setMapChoices(await loadMapChoiceData(campaignId, after).catch(() => null));
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  const updateFile = (name: string, changes: Partial<FileEntry>) => {
    setFiles((prev) => prev.map((f) => (f.name === name ? { ...f, ...changes } : f)));
  };

  // Map reading runs after the text is indexed, one request per map page, so a
  // module with several large maps never hits a single request's time limit.
  // Starts over after (re-)indexing and from "Try again"; the server skips a
  // file whose maps are already up to date.
  const handleReadMaps = async (name: string) => {
    if (scansInProgress.current.has(name)) return;
    scansInProgress.current.add(name);
    await runMapScan(campaignId, name, true, (changes) => updateFile(name, changes));
    scansInProgress.current.delete(name);
    await refreshMapChoices();
  };

  // A map page the search missed, named by its page number: the server queues
  // it, and the usual reading loop reads it (one page read).
  const handleAddPage = async (name: string) => {
    if (scansInProgress.current.has(name)) return;
    const pageNumber = Number(pageInputs[name]);
    updateFile(name, { addPageError: undefined });
    const res = await fetch(`/api/campaigns/${campaignId}/modules/maps`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: name, pageNumber }),
    }).catch(() => null);
    if (!res || !res.ok) {
      const body = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {};
      updateFile(name, { addPageError: body.error ?? 'Could not add the page. Please try again.' });
      return;
    }
    setPageInputs((prev) => ({ ...prev, [name]: '' }));
    scansInProgress.current.add(name);
    await runMapScan(campaignId, name, false, (changes) => updateFile(name, changes));
    scansInProgress.current.delete(name);
    await refreshMapChoices();
  };

  const handleIndex = async (name: string) => {
    updateFile(name, { indexStatus: 'indexing', indexError: undefined, mapStatus: undefined });
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/modules/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: name }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Failed to index file.' }));
        throw new Error(body.error ?? 'Failed to index file.');
      }
      updateFile(name, { indexStatus: 'indexed' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to index file.';
      updateFile(name, { indexStatus: 'error', indexError: message });
      return;
    }
    if (hasMapsToRead(name)) await handleReadMaps(name);
  };

  const handlePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !folderPath) return;
    setError('');
    // A map image is known by its name: ask for it before uploading.
    if (isImageMapFile(file.name)) {
      setPendingImage({ file, mapName: mapNameFromFile(file.name) });
      return;
    }
    void handleUpload(file);
  };

  const handleUploadImage = () => {
    if (!pendingImage) return;
    const mapName = pendingImage.mapName.trim();
    if (!mapName) {
      setError('Give the map a name.');
      return;
    }
    const extension = pendingImage.file.name
      .slice(pendingImage.file.name.lastIndexOf('.'))
      .toLowerCase();
    const file = pendingImage.file;
    setPendingImage(null);
    void handleUpload(file, `${mapName}${extension}`);
  };

  /** Uploads a picked file, under uploadName when given (a named map image). */
  const handleUpload = async (file: File, uploadName?: string) => {
    if (!folderPath) return;

    setError('');
    const lowerName = file.name.toLowerCase();
    // Browser MIME sniffing for .md is unreliable (often reports empty or
    // text/plain depending on OS), so accept on either a known MIME type OR a
    // recognized extension.
    const hasAcceptedExtension = ACCEPTED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    const hasAcceptedMime = ACCEPTED_MIME_TYPES.includes(file.type);
    if (!hasAcceptedExtension && !hasAcceptedMime) {
      setError('Only PDF, plain text, Markdown, or map image (PNG, JPG, GIF) files are supported.');
      return;
    }
    if (file.size > FILE_MAX_BYTES) {
      setError(`File must be ${FILE_MAX_BYTES / (1024 * 1024)}MB or smaller.`);
      return;
    }

    setUploading(true);
    try {
      const supabase = createClient();
      await assertWithinQuota(
        supabase,
        BUCKET,
        folderPath,
        file.size,
        CAMPAIGN_QUOTA_BYTES,
        'modules & files'
      );

      const storageName = toStorageName(uploadName ?? file.name);
      const { error: uploadError } = await supabase.storage
        .from(BUCKET)
        .upload(`${folderPath}/${storageName}`, file, {
          contentType: file.type || 'application/octet-stream',
        });
      if (uploadError) throw uploadError;

      setFiles((prev) => [
        ...prev,
        {
          name: storageName,
          displayName: toDisplayName(storageName),
          sizeBytes: file.size,
          indexStatus: 'indexing',
        },
      ]);
      setUsedBytes((prev) => (prev ?? 0) + file.size);
      setUploading(false);
      // Fire-and-continue: indexing runs in the background from the player's point
      // of view — the row shows its own progress bar rather than blocking upload.
      void handleIndex(storageName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload file.');
      setUploading(false);
    }
  };

  const handleDownload = async (name: string) => {
    if (!folderPath) return;
    const supabase = createClient();
    const { data, error: signError } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(`${folderPath}/${name}`, 60);
    if (signError || !data) {
      setError(signError?.message ?? 'Failed to generate download link.');
      return;
    }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const handleDelete = async (name: string) => {
    if (!folderPath) return;
    // The index first, then the file: if removing the index fails, the file
    // stays (and can be deleted again) rather than leaving its text and maps
    // searchable with no file to show for them.
    if (!(await removeFileIndex(campaignId, name))) {
      setError('Could not delete this file. Please try again.');
      return;
    }
    const supabase = createClient();
    const { error: deleteError } = await supabase.storage
      .from(BUCKET)
      .remove([`${folderPath}/${name}`]);
    if (deleteError) {
      // The index is already gone: show the file as needing indexing again.
      setError(deleteError.message);
      setFiles((prev) =>
        prev.map((f) =>
          f.name === name ? { ...f, indexStatus: 'error', indexError: 'Not indexed yet.' } : f
        )
      );
      return;
    }
    const deleted = files.find((f) => f.name === name);
    setFiles((prev) => prev.filter((f) => f.name !== name));
    if (deleted) {
      setUsedBytes((prev) => (prev !== null ? Math.max(0, prev - deleted.sizeBytes) : prev));
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    await handleDelete(pendingDelete.name);
    setDeleting(false);
    setPendingDelete(null);
  };

  return (
    <div className={styles.infoPanel}>
      <h3 className={styles.infoPanelTitle}>Modules &amp; Files</h3>

      {usedBytes !== null && (
        <div className={styles.quotaWrap}>
          <div className={styles.quotaTrack} role="progressbar" aria-label="Storage used">
            <div
              className={`${styles.quotaFill} ${usedBytes / CAMPAIGN_QUOTA_BYTES >= 0.9 ? styles.quotaFillWarning : ''}`}
              style={{ width: `${Math.min(100, (usedBytes / CAMPAIGN_QUOTA_BYTES) * 100)}%` }}
            />
          </div>
          <span className={styles.quotaLabel}>
            {formatSize(usedBytes)} of {formatSize(CAMPAIGN_QUOTA_BYTES)} used
          </span>
        </div>
      )}

      <p className={styles.explainer}>
        PDF, plain text, or Markdown files are indexed automatically after upload. The Game Master
        uses them to run your module, and the Rules Arbiter uses them for rules questions, ahead of
        the built-in rules. Maps in PDFs, and map images (PNG, JPG, GIF) you upload for extra levels
        or rooms, are read automatically. If a PDF map is missed, add its page under the file. A
        hand-drawn or separately scanned map reads best uploaded as an image with numbered rooms.
        Everything you upload here is treated as part of the
        module; when two uploads disagree, the newer one wins. PDFs still need a real text layer;
        fully scanned PDFs can&apos;t be indexed. Up to 50MB per file, 100MB total per campaign.
      </p>

      {loading ? (
        <p className={styles.placeholder}>Loading…</p>
      ) : files.length > 0 ? (
        <div className={styles.fileList}>
          {files.map((f) => (
            <div key={f.name} className={styles.fileRow}>
              <div className={styles.fileMain}>
                <button
                  type="button"
                  className={styles.fileName}
                  onClick={() => void handleDownload(f.name)}
                  title="Download"
                >
                  {f.displayName}
                </button>
                <span className={styles.fileSize}>{formatSize(f.sizeBytes)}</span>
                <button
                  type="button"
                  className={styles.btnDelete}
                  onClick={() => setPendingDelete(f)}
                  disabled={f.indexStatus === 'indexing'}
                  title={
                    f.indexStatus === 'indexing' ? 'Available once indexing finishes' : undefined
                  }
                  aria-label={`Delete ${f.displayName}`}
                >
                  ×
                </button>
              </div>

              {f.indexStatus === 'indexing' && (
                <div className={styles.progressTrack} role="progressbar" aria-label="Indexing">
                  <div className={styles.progressBar} />
                </div>
              )}
              {f.indexStatus === 'indexed' && (
                <span className={styles.statusIndexed}>Indexed ✓</span>
              )}
              {f.indexStatus === 'indexed' && hasMapsToRead(f.name) && (
                <div className={styles.mapRow}>
                  {f.mapStatus && <span className={styles.mapStatus}>{f.mapStatus}</span>}
                  {/* Only when something failed: maps are otherwise read once, automatically. */}
                  {f.canRetry && !f.readingMaps && (
                    <button
                      type="button"
                      className={styles.btnRetry}
                      onClick={() => void handleReadMaps(f.name)}
                    >
                      Try again
                    </button>
                  )}
                </div>
              )}
              {/* A PDF map the search missed: the player names its page. */}
              {f.indexStatus === 'indexed' &&
                hasMapsToRead(f.name) &&
                !isImageMapFile(f.name) &&
                f.mapStatus &&
                !f.readingMaps && (
                  <form
                    className={styles.addPageForm}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleAddPage(f.name);
                    }}
                  >
                    <label className={styles.addPageLabel} htmlFor={`add-page-${f.name}`}>
                      Missed a map? Add its page
                    </label>
                    <input
                      id={`add-page-${f.name}`}
                      className={styles.addPageInput}
                      type="number"
                      min={1}
                      inputMode="numeric"
                      placeholder="Page"
                      value={pageInputs[f.name] ?? ''}
                      onChange={(e) =>
                        setPageInputs((prev) => ({ ...prev, [f.name]: e.target.value }))
                      }
                    />
                    <button
                      type="submit"
                      className={styles.btnAddPage}
                      disabled={!pageInputs[f.name]}
                    >
                      Add
                    </button>
                    {f.addPageError && (
                      <span className={styles.addPageError} role="alert">
                        {f.addPageError}
                      </span>
                    )}
                  </form>
                )}
              {f.indexStatus === 'indexed' &&
                hasMapsToRead(f.name) &&
                mapChoices &&
                !f.readingMaps && (
                  <MapLinkChoices
                    campaignId={campaignId}
                    fileName={f.name}
                    data={mapChoices}
                    onChanged={() => void refreshMapChoices()}
                  />
                )}
              {f.indexStatus === 'error' && (
                <div className={styles.statusErrorRow}>
                  <span className={styles.statusError}>{f.indexError ?? 'Indexing failed.'}</span>
                  <button
                    type="button"
                    className={styles.btnRetry}
                    onClick={() => void handleIndex(f.name)}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.placeholder}>No modules or files uploaded yet.</p>
      )}

      {pendingImage && (
        <div className={styles.mapNameForm}>
          <label className={styles.mapNameField}>
            <span className={styles.mapNameLabel}>Map name</span>
            <input
              className={styles.mapNameInput}
              value={pendingImage.mapName}
              onChange={(e) => setPendingImage({ ...pendingImage, mapName: e.target.value })}
            />
          </label>
          <p className={styles.mapNameHelp}>
            Name the map the way the Game Master should call it, for example &quot;Level 4 Tower
            Top&quot;. Which level is above or below another is read from the stairs and markers
            printed on the maps. To spell out how a level connects, add a sentence to the
            campaign&apos;s Module &amp; Campaign Info or a text upload, for example &quot;Level 4
            is reached by the stairs in Room 22 of Level 3.&quot;
          </p>
          <div className={styles.mapNameActions}>
            <button type="button" className={styles.btnUpload} onClick={handleUploadImage}>
              Upload Map
            </button>
            <button type="button" className={styles.btnRetry} onClick={() => setPendingImage(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className={styles.uploadRow}>
        <input
          type="file"
          accept="application/pdf,text/plain,text/markdown,image/png,image/jpeg,image/gif,.pdf,.txt,.md,.png,.jpg,.jpeg,.gif"
          id="campaignFileUpload"
          className={styles.fileInput}
          onChange={handlePick}
          disabled={uploading || pendingImage !== null}
        />
        <label htmlFor="campaignFileUpload" className={styles.btnUpload} aria-disabled={uploading}>
          {uploading ? 'Uploading…' : '+ Upload File'}
        </label>
      </div>

      {error && <p className={styles.errorMsg}>{error}</p>}

      <ConfirmModal
        open={pendingDelete !== null}
        title="Delete File"
        message={`Delete "${pendingDelete?.displayName ?? ''}"? This cannot be undone.`}
        confirmLabel="Delete"
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
