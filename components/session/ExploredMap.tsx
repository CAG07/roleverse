'use client';

// The session's fog-of-war player map: the module's own map page, with only
// the rooms the party has explored (campaigns.explored_rooms) and the
// corridors between them revealed under a dim shroud, and the party's own
// room left bright. Explored areas stay revealed for good. Hidden
// exits (secret, false and trap doors) of explored rooms stay under a patch of
// fog until the party walks through them or the player marks one found. A
// mini map sits in the right bar; selecting it opens the full map, with a tab
// per explored map. Drawn in the browser from data already stored (map page
// images and the map scan's rooms), so it costs no AI. Shown only with AI
// Assist on (SessionPageClient) and for campaigns whose uploads have maps.

import { useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { mapImagePath } from '@/lib/rag/map-image-path';
import {
  addExploredEntry,
  exploredList,
  exploredRoomSet,
  foundEntry,
  foundExitSet,
  roomId,
  seenEntry,
  withEntry,
  type ExploredRoom,
} from '@/lib/maps/explored';
import {
  fogShapes,
  hiddenExitsOf,
  normKey,
  parseExits,
  revealedBounds,
  type FogRoom,
  type Patch,
} from '@/lib/maps/fog';
import { loadPlayMaps, type SavedPosition } from './play-maps';
import styles from './ExploredMap.module.css';

interface ExploredMapProps {
  campaignId: string;
  /** Changes after each Game Master reply and position change, so the map redraws. */
  refreshKey: number;
}

/** One scanned map on one page, as used in play. */
interface MapPage {
  id: string;
  /** The name it plays under. */
  label: string;
  fileName: string;
  pageNumber: number;
  /** The scanned map's own label (part of each explored entry). */
  sourceLabel: string;
  rooms: { key: string; x: number; y: number; connectsTo: string[]; content: string }[];
}

interface Loaded {
  userId: string;
  pages: MapPage[];
  explored: string[];
  position: SavedPosition | null;
}

type RoomRow = { content: string; metadata: Record<string, unknown> };

/** Rows per request; every scanned room is read, a page of rows at a time. */
const ROW_PAGE = 1000;
const MAX_ROOM_ROWS = 10_000;

async function loadRoomRows(campaignId: string): Promise<RoomRow[]> {
  const supabase = createClient();
  const rows: RoomRow[] = [];
  for (let from = 0; from < MAX_ROOM_ROWS; from += ROW_PAGE) {
    const { data, error } = await supabase
      .from('campaign_embeddings')
      .select('content, metadata')
      .eq('campaign_id', campaignId)
      .eq('source_type', 'user_pdf')
      .eq('metadata->>category', 'map_layout')
      .not('metadata->>roomKey', 'is', null)
      .order('id')
      .range(from, from + ROW_PAGE - 1);
    if (error || !data) break;
    rows.push(...(data as RoomRow[]));
    if (data.length < ROW_PAGE) break;
  }
  return rows;
}

async function loadExploredMap(campaignId: string): Promise<Loaded | null> {
  const supabase = createClient();
  const [{ data: auth }, play, { data: campaign }, roomRows] = await Promise.all([
    supabase.auth.getUser(),
    loadPlayMaps(campaignId),
    supabase.from('campaigns').select('explored_rooms').eq('id', campaignId).maybeSingle(),
    loadRoomRows(campaignId),
  ]);
  if (!auth.user || play.maps.length === 0) return null;

  const pages: MapPage[] = [];
  for (const map of play.maps) {
    for (const source of map.sources) {
      const rooms = roomRows
        .filter(
          (r) =>
            r.metadata.title === source.fileName &&
            Number(r.metadata.pageNumber) === source.pageNumber &&
            r.metadata.mapLabel === source.mapLabel
        )
        .flatMap((r) => {
          const p = r.metadata.position as { x?: unknown; y?: unknown } | undefined;
          if (typeof p?.x !== 'number' || typeof p?.y !== 'number') return [];
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return [];
          const connectsTo = Array.isArray(r.metadata.connectsTo)
            ? r.metadata.connectsTo.map(String)
            : [];
          return [
            { key: String(r.metadata.roomKey), x: p.x, y: p.y, connectsTo, content: r.content },
          ];
        });
      if (rooms.length === 0) continue;
      pages.push({
        id: `${source.fileName}|${source.pageNumber}|${source.mapLabel}`,
        label: map.mapLabel,
        fileName: source.fileName,
        pageNumber: source.pageNumber,
        sourceLabel: source.mapLabel,
        rooms,
      });
    }
  }
  let explored = exploredList(campaign?.explored_rooms);
  // A party already in a room the trail doesn't hold (it was there before the
  // trail was kept, say) has that room added once, as a position seen; it never
  // counts as walking through a door.
  const position = play.position;
  const here = position && !position.beside ? pageOfPosition(pages, position) : undefined;
  if (here && position && !exploredRoomSet(explored).has(roomId(roomOf(here, position.roomKey)))) {
    const entry = seenEntry(roomOf(here, position.roomKey));
    await addExploredEntry(supabase, campaignId, entry);
    explored = withEntry(explored, entry);
  }
  return { userId: auth.user.id, pages, explored, position };
}

function roomOf(page: MapPage, roomKey: string): ExploredRoom {
  return {
    fileName: page.fileName,
    pageNumber: page.pageNumber,
    mapLabel: page.sourceLabel,
    roomKey,
  };
}

/** The page the party is on, if any. */
function pageOfPosition(pages: MapPage[], position: SavedPosition | null): MapPage | undefined {
  if (!position) return undefined;
  const label = position.sourceLabel ?? position.mapLabel;
  return pages.find(
    (p) =>
      p.fileName === position.fileName &&
      p.pageNumber === position.pageNumber &&
      p.sourceLabel === label &&
      p.rooms.some((r) => normKey(r.key) === normKey(position.roomKey))
  );
}

/** The room keys explored on a page. */
function exploredOn(page: MapPage, explored: Set<string>): Set<string> {
  return new Set(
    page.rooms.filter((r) => explored.has(roomId(roomOf(page, r.key)))).map((r) => normKey(r.key))
  );
}

type PageImage =
  { id: string; url: string; width: number; height: number } | { id: string; failed: true };

/** A page image's signed address and pixel size, fetched again only when the page changes. */
function usePageImage(userId: string, campaignId: string, page: MapPage | undefined) {
  const [image, setImage] = useState<PageImage | null>(null);
  const id = page?.id;
  const fileName = page?.fileName;
  const pageNumber = page?.pageNumber;
  useEffect(() => {
    if (!id || !fileName || pageNumber === undefined || !userId) return;
    let cancelled = false;
    void (async () => {
      const { data } = await createClient()
        .storage.from('campaign-pdfs')
        .createSignedUrl(mapImagePath(userId, campaignId, fileName, pageNumber), 3600);
      if (cancelled) return;
      if (!data?.signedUrl) {
        setImage({ id, failed: true });
        return;
      }
      const img = new Image();
      img.onload = () => {
        if (!cancelled)
          setImage({ id, url: data.signedUrl, width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        if (!cancelled) setImage({ id, failed: true });
      };
      img.src = data.signedUrl;
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, campaignId, id, fileName, pageNumber]);
  return image && id && image.id === id ? image : null;
}

interface FogViewProps {
  page: MapPage;
  image: { url: string; width: number; height: number };
  explored: string[];
  position: SavedPosition | null;
  mini?: boolean;
  onPatch?: (patch: Patch) => void;
}

/** An SVG polygon's points attribute. */
const polygonPoints = (points: { x: number; y: number }[]) =>
  points.map((p) => `${p.x},${p.y}`).join(' ');

function FogView({ page, image, explored, position, mini = false, onPatch }: FogViewProps) {
  const fogMaskId = useId();
  const shroudMaskId = useId();
  const blurId = useId();
  const rooms: FogRoom[] = page.rooms.map((r) => ({
    key: r.key,
    x: r.x * image.width,
    y: r.y * image.height,
    connectsTo: r.connectsTo,
    exits: parseExits(r.content),
  }));
  const hiddenOf = (room: ExploredRoom) => {
    if (roomId(room) !== roomId(roomOf(page, room.roomKey))) return [];
    const r = page.rooms.find((x) => normKey(x.key) === normKey(room.roomKey));
    return r ? hiddenExitsOf(parseExits(r.content)) : [];
  };
  const found = foundExitSet(explored, hiddenOf);
  const current = pageOfPosition([page], position) ? position!.roomKey : null;
  const shapes = fogShapes(rooms, {
    explored: exploredOn(page, exploredRoomSet(explored)),
    isFound: (roomKey, exit) => found.has(foundEntry(roomOf(page, roomKey), exit)),
    current,
    width: image.width,
    height: image.height,
  });
  // The mini map frames everything explored on the page; the full map shows the whole map.
  const view = mini ? revealedBounds(shapes, shapes.spacing * 6) : shapes.bounds;
  const page0 = { x: 0, y: 0, width: image.width, height: image.height };
  // The masks reach past the page, so their softened edges don't thin the fog at its border.
  const edge = shapes.spacing;
  const beyond = {
    x: -edge,
    y: -edge,
    width: image.width + edge * 2,
    height: image.height + edge * 2,
  };

  const revealed = (fill: string) => (
    <>
      {shapes.bands.map((b, i) => (
        <line
          key={`b${i}`}
          x1={b.x1}
          y1={b.y1}
          x2={b.x2}
          y2={b.y2}
          stroke={fill}
          strokeWidth={b.width}
          strokeLinecap="round"
        />
      ))}
      {shapes.areas.map((a, i) => (
        <polygon key={`a${i}`} points={polygonPoints(a.points)} fill={fill} />
      ))}
    </>
  );

  // Three layers, as in a strategy game's fog of war: solid fog over what the
  // party hasn't explored (and over hidden exits not yet found), a dim shroud
  // over what it has, and the party's own room left bright. Both masks are
  // softened at the edges. The fog covers the whole page, so nothing outside
  // the map's rooms shows when the view is wider or taller than the map.
  return (
    <svg
      className={mini ? styles.miniSvg : styles.fullSvg}
      viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
      role={onPatch ? 'group' : 'img'}
      aria-label={`Explored map of ${page.label}`}
    >
      <defs>
        <filter id={blurId} filterUnits="userSpaceOnUse" {...beyond}>
          <feGaussianBlur stdDeviation={shapes.spacing * 0.06} />
        </filter>
        <mask id={fogMaskId} maskUnits="userSpaceOnUse" {...beyond}>
          <g filter={`url(#${blurId})`}>
            <rect {...beyond} fill="white" />
            {revealed('black')}
            {shapes.patches.map((p, i) => (
              <circle key={`p${i}`} cx={p.x} cy={p.y} r={p.r} fill="white" />
            ))}
          </g>
        </mask>
        <mask id={shroudMaskId} maskUnits="userSpaceOnUse" {...beyond}>
          <g filter={`url(#${blurId})`}>
            <rect {...beyond} fill="black" />
            {revealed('white')}
            {shapes.currentArea && (
              <polygon points={polygonPoints(shapes.currentArea.points)} fill="black" />
            )}
          </g>
        </mask>
      </defs>
      <image href={image.url} {...page0} preserveAspectRatio="none" />
      <rect className={styles.shroud} {...page0} mask={`url(#${shroudMaskId})`} />
      <rect className={styles.fog} {...page0} mask={`url(#${fogMaskId})`} />
      {onPatch &&
        shapes.patches.map((p, i) => (
          <circle
            key={`t${i}`}
            className={styles.patchTarget}
            cx={p.x}
            cy={p.y}
            r={p.r}
            role="button"
            tabIndex={0}
            aria-label={`Hidden feature in Room ${p.roomKey}. Select to mark it found.`}
            onClick={() => onPatch(p)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onPatch(p);
              }
            }}
          />
        ))}
    </svg>
  );
}

function MapImageState({ image }: { image: PageImage | null }) {
  return (
    <span className={styles.loading}>
      {image && 'failed' in image ? 'The map image is not available.' : 'Loading map…'}
    </span>
  );
}

export default function ExploredMap({ campaignId, refreshKey }: ExploredMapProps) {
  const [data, setData] = useState<Loaded | null>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const [pendingPatch, setPendingPatch] = useState<{ page: MapPage; patch: Patch } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadExploredMap(campaignId).then((loaded) => {
      if (!cancelled) setData(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [campaignId, refreshKey, reload]);

  const explored = exploredRoomSet(data?.explored ?? []);
  const current = data ? pageOfPosition(data.pages, data.position) : undefined;
  const shownPages = (data?.pages ?? []).filter(
    (p) => p === current || exploredOn(p, explored).size > 0
  );
  const miniPage = current ?? shownPages.at(-1);
  const fullPage = shownPages.find((p) => p.id === tab) ?? miniPage;
  const miniImage = usePageImage(data?.userId ?? '', campaignId, miniPage);
  const fullImage = usePageImage(data?.userId ?? '', campaignId, open ? fullPage : undefined);

  if (!data || data.pages.length === 0) return null;

  const close = () => {
    setOpen(false);
    setPendingPatch(null);
  };

  const markFound = async () => {
    if (!pendingPatch) return;
    const { page, patch } = pendingPatch;
    await addExploredEntry(
      createClient(),
      campaignId,
      foundEntry(roomOf(page, patch.roomKey), patch.exit)
    );
    setPendingPatch(null);
    setReload((n) => n + 1);
  };

  return (
    <div className={styles.section}>
      <div className={styles.sectionLabel}>Map</div>
      {!miniPage ? (
        <p className={styles.empty}>The map fills in as the party explores.</p>
      ) : (
        <button
          type="button"
          className={styles.miniButton}
          onClick={() => {
            setTab(miniPage.id);
            setOpen(true);
          }}
          aria-label="Open the full explored map"
        >
          {miniImage && !('failed' in miniImage) ? (
            <FogView
              page={miniPage}
              image={miniImage}
              explored={data.explored}
              position={data.position}
              mini
            />
          ) : (
            <MapImageState image={miniImage} />
          )}
          <span className={styles.miniCaption}>{miniPage.label}</span>
        </button>
      )}

      {open && fullPage && (
        <div className={styles.overlay} role="presentation" onClick={close}>
          <div
            className={styles.dialog}
            role="dialog"
            aria-modal="true"
            aria-label="Explored map"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className={styles.closeBtn}
              onClick={close}
              aria-label="Close the map"
            >
              <X size={16} />
            </button>
            {shownPages.length > 1 && (
              <div className={styles.tabs} role="tablist">
                {shownPages.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={p.id === fullPage.id}
                    className={`${styles.tab}${p.id === fullPage.id ? ` ${styles.tabActive}` : ''}`}
                    onClick={() => {
                      setTab(p.id);
                      setPendingPatch(null);
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            )}
            <div className={styles.fullArea}>
              {fullImage && !('failed' in fullImage) ? (
                <FogView
                  page={fullPage}
                  image={fullImage}
                  explored={data.explored}
                  position={data.position}
                  onPatch={(patch) => setPendingPatch({ page: fullPage, patch })}
                />
              ) : (
                <MapImageState image={fullImage} />
              )}
            </div>
            {pendingPatch ? (
              <div className={styles.confirmBar} role="alert">
                <span>
                  Mark the hidden {pendingPatch.patch.exit.via}
                  {pendingPatch.patch.exit.direction
                    ? ` on the ${pendingPatch.patch.exit.direction} wall`
                    : ''}{' '}
                  of Room {pendingPatch.patch.roomKey} as found?
                </span>
                <button
                  type="button"
                  className={styles.confirmBtn}
                  onClick={() => void markFound()}
                >
                  Mark found
                </button>
                <button
                  type="button"
                  className={styles.cancelBtn}
                  onClick={() => setPendingPatch(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <p className={styles.hint}>
                Explored areas stay revealed; the party&apos;s room is the bright one. Fogged
                patches hide features the party hasn&apos;t found; select one to mark it found.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
