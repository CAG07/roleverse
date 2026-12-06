'use client';

// The session's fog-of-war player map: the module's own map page, with only
// the rooms the party has explored (campaigns.explored_rooms) and the
// corridors between them revealed under a dim shroud, and the party's own
// room left bright. Explored areas stay revealed for good. Hidden
// exits (secret, false and trap doors) of explored rooms stay under a patch of
// fog until the party walks through them or the player marks one found. A
// mini map sits in the right bar; selecting it opens the full map, with a tab
// per explored map. In the full map, Mark explored puts a numbered marker on
// every room (on every map) so the player can reveal rooms the party explored
// before the map kept track, without moving the party; a room marked by
// mistake can be fogged again, but never one the party visited in play.
// Drawn in the browser from data already stored (map page images and the map
// scan's rooms), so it costs no AI. Shown only with AI Assist on
// (SessionPageClient) and for campaigns whose uploads have maps.

import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { mapImagePath } from '@/lib/rag/map-image-path';
import {
  addExploredEntry,
  exploredList,
  exploredRoomSet,
  foundEntry,
  foundExitSet,
  markEntry,
  markedOnlySet,
  removeExploredMark,
  roomId,
  seenEntry,
  withEntry,
  withoutMark,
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

/** Marking rooms explored on the full map. */
interface Marking {
  /** Rooms (roomId) only marked explored: these can be fogged again. */
  markedOnly: Set<string>;
  /** Rooms (roomId) whose change is still saving. */
  saving: Set<string>;
  onToggle: (roomKey: string) => void;
}

interface FogViewProps {
  page: MapPage;
  image: { url: string; width: number; height: number };
  explored: string[];
  position: SavedPosition | null;
  mini?: boolean;
  onPatch?: (patch: Patch) => void;
  marking?: Marking;
}

/** An SVG polygon's points attribute. */
const polygonPoints = (points: { x: number; y: number }[]) =>
  points.map((p) => `${p.x},${p.y}`).join(' ');

/** A room key as printed on its marker: "Room 12." shows as "12". */
const markerText = (key: string) =>
  key
    .trim()
    .replace(/^room\s+/i, '')
    .replace(/[.:)]+$/, '');

const byRoomKey = (a: { key: string }, b: { key: string }) =>
  markerText(a.key).localeCompare(markerText(b.key), undefined, { numeric: true });

function FogView({
  page,
  image,
  explored,
  position,
  mini = false,
  onPatch,
  marking,
}: FogViewProps) {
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
  const exploredKeys = exploredOn(page, exploredRoomSet(explored));
  const shapes = fogShapes(rooms, {
    explored: exploredKeys,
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
      {marking && (
        <RoomMarkers
          page={page}
          image={image}
          view={view}
          spacing={shapes.spacing}
          exploredKeys={exploredKeys}
          current={current}
          marking={marking}
        />
      )}
    </svg>
  );
}

interface RoomMarkersProps {
  page: MapPage;
  image: { width: number; height: number };
  view: { width: number; height: number };
  spacing: number;
  /** Room keys explored on the page (normKey). */
  exploredKeys: Set<string>;
  current: string | null;
  marking: Marking;
}

/**
 * A numbered marker on each room, like the room numbers printed on a module
 * map: an open box for a room not explored (select to mark it), a filled one
 * for a room the player marked (select to fog it again), and a muted one for
 * a room the party visited in play (it stays revealed). Sized to the view,
 * so they read the same on any screen, and kept smaller than the gap between
 * rooms so neighbours don't overlap.
 */
function RoomMarkers({
  page,
  image,
  view,
  spacing,
  exploredKeys,
  current,
  marking,
}: RoomMarkersProps) {
  const size = Math.min(Math.max(view.width, view.height) * 0.024, spacing * 0.6);
  return (
    <g>
      {[...page.rooms].sort(byRoomKey).map((r) => {
        const key = normKey(r.key);
        const id = roomId(roomOf(page, r.key));
        const isCurrent = current !== null && normKey(current) === key;
        const marked = marking.markedOnly.has(id) && !isCurrent;
        const locked = !marked && (isCurrent || exploredKeys.has(key));
        const saving = marking.saving.has(id);
        const text = markerText(r.key);
        const width = Math.max(size, size * 0.62 * text.length + size * 0.45);
        const cx = r.x * image.width;
        const cy = r.y * image.height;
        const box = (
          <>
            <rect
              className={styles.markerBox}
              x={cx - width / 2}
              y={cy - size / 2}
              width={width}
              height={size}
              vectorEffect="non-scaling-stroke"
            />
            <text
              className={styles.markerText}
              x={cx}
              y={cy}
              fontSize={size * 0.58}
              textAnchor="middle"
              dominantBaseline="central"
            >
              {text}
            </text>
          </>
        );
        if (locked) {
          return (
            <g
              key={id}
              className={`${styles.marker} ${styles.markerLocked}`}
              role="img"
              aria-label={`Room ${text}, explored in play`}
            >
              <title>{`Room ${text}: explored in play`}</title>
              {box}
            </g>
          );
        }
        const toggle = () => {
          if (!saving) marking.onToggle(r.key);
        };
        const action = marked ? 'Fog it again' : 'Mark explored';
        return (
          <g
            key={id}
            className={`${styles.marker} ${marked ? styles.markerMarked : styles.markerOpen}${
              saving ? ` ${styles.markerSaving}` : ''
            }`}
            role="button"
            tabIndex={0}
            aria-pressed={marked}
            aria-busy={saving}
            aria-label={`Room ${text}${marked ? ', marked explored' : ''}. ${action}.`}
            onClick={toggle}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggle();
              }
            }}
          >
            <title>{`Room ${text}: ${action.toLowerCase()}`}</title>
            {box}
          </g>
        );
      })}
    </g>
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
  const [marking, setMarking] = useState(false);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  // Mark changes save one at a time, so quick clicks can't overwrite each other.
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());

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
  // While marking, every map is offered, explored or not.
  const tabPages = marking ? (data?.pages ?? []) : shownPages;
  const fullPage = tabPages.find((p) => p.id === tab) ?? miniPage ?? data?.pages[0];
  const miniImage = usePageImage(data?.userId ?? '', campaignId, miniPage);
  const fullImage = usePageImage(data?.userId ?? '', campaignId, open ? fullPage : undefined);

  if (!data || data.pages.length === 0) return null;

  const close = () => {
    setOpen(false);
    setPendingPatch(null);
    setMarking(false);
    setError('');
  };

  const openFull = (page: MapPage, startMarking = false) => {
    setTab(page.id);
    setMarking(startMarking);
    setOpen(true);
  };

  const markedOnly = markedOnlySet(data.explored);

  // Shown at once, saved in turn; put back if the save fails.
  const toggleRoom = (page: MapPage, roomKey: string) => {
    const room = roomOf(page, roomKey);
    const id = roomId(room);
    const unmark = markedOnly.has(id);
    const apply = (undo: boolean) =>
      setData(
        (d) =>
          d && {
            ...d,
            explored:
              unmark !== undo
                ? withoutMark(d.explored, room)
                : withEntry(d.explored, markEntry(room)),
          }
      );
    apply(false);
    setError('');
    setSaving((s) => new Set(s).add(id));
    saveQueue.current = saveQueue.current.then(async () => {
      const supabase = createClient();
      const ok = unmark
        ? await removeExploredMark(supabase, campaignId, room)
        : await addExploredEntry(supabase, campaignId, markEntry(room));
      if (!ok) {
        apply(true);
        setError('Could not save the map. Please try again.');
      }
      setSaving((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    });
  };

  // Two maps under one name (printed on two pages, say) are told apart by page.
  const tabLabel = (page: MapPage) =>
    tabPages.some((p) => p !== page && p.label === page.label)
      ? `${page.label} (page ${page.pageNumber})`
      : page.label;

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
        <>
          <p className={styles.empty}>The map fills in as the party explores.</p>
          <button
            type="button"
            className={styles.emptyMarkBtn}
            onClick={() => openFull(data.pages[0], true)}
          >
            Mark rooms already explored
          </button>
        </>
      ) : (
        <button
          type="button"
          className={styles.miniButton}
          onClick={() => openFull(miniPage)}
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
            <div className={styles.toolbar}>
              {tabPages.length > 1 ? (
                <div className={styles.tabs} role="tablist">
                  {tabPages.map((p) => (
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
                      {tabLabel(p)}
                    </button>
                  ))}
                </div>
              ) : (
                <span className={styles.toolbarTitle}>{fullPage.label}</span>
              )}
              <button
                type="button"
                className={`${styles.markBtn}${marking ? ` ${styles.markBtnActive}` : ''}`}
                aria-pressed={marking}
                onClick={() => {
                  setMarking((m) => !m);
                  setPendingPatch(null);
                  setError('');
                }}
              >
                {marking ? 'Done' : 'Mark explored'}
              </button>
            </div>
            <div className={styles.fullArea}>
              {fullImage && !('failed' in fullImage) ? (
                <FogView
                  page={fullPage}
                  image={fullImage}
                  explored={data.explored}
                  position={data.position}
                  onPatch={(patch) => setPendingPatch({ page: fullPage, patch })}
                  marking={
                    marking
                      ? {
                          markedOnly,
                          saving,
                          onToggle: (roomKey) => toggleRoom(fullPage, roomKey),
                        }
                      : undefined
                  }
                />
              ) : (
                <MapImageState image={fullImage} />
              )}
            </div>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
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
            ) : marking ? (
              <div className={styles.markingHelp}>
                <p className={styles.hint}>
                  Select each room the party has already explored; select a room you marked to fog
                  it again. Use the tabs for other levels. The party doesn&apos;t move.
                </p>
                <ul className={styles.legend} aria-label="Room markers">
                  <li>
                    <span className={`${styles.swatch} ${styles.swatchOpen}`} aria-hidden="true" />
                    Not explored
                  </li>
                  <li>
                    <span
                      className={`${styles.swatch} ${styles.swatchMarked}`}
                      aria-hidden="true"
                    />
                    Marked by you
                  </li>
                  <li>
                    <span
                      className={`${styles.swatch} ${styles.swatchLocked}`}
                      aria-hidden="true"
                    />
                    Explored in play (stays revealed)
                  </li>
                </ul>
              </div>
            ) : (
              <p className={styles.hint}>
                Explored areas stay revealed; the party&apos;s room is the bright one. Fogged
                patches hide features the party hasn&apos;t found; select one to mark it found. To
                reveal rooms explored earlier, choose Mark explored.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
