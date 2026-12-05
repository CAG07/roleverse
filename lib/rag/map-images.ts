// lib/rag/map-images.ts
// Saved images of module map pages, so the Game Master can look at the map
// itself during play instead of relying only on the text the scan read from it.
//
// index-map-pages.ts saves each map page's high-resolution render when the
// page is read. During play, map-rooms.ts asks for a view around the party's
// room: a zoomed crop centred on where the scan saw that room (its position),
// or the whole page when the position isn't known. Corridors, junctions and
// door symbols then come straight from the picture.
//
// Images live under the player's own storage folder but outside the campaign
// folder (<user>/map-images/<campaign>/<file>/page-<n>.png), so they don't
// count toward the campaign's upload limit or show in Modules & Files.

import type { SupabaseClient } from '@supabase/supabase-js';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { MODULE_BUCKET } from '@/lib/campaigns/module-file-access';

/** Share of the page's long edge that a room view covers, centred on the room.
 * Wide enough to show the rooms and corridors around it and to absorb an
 * approximate room position. */
const ROOM_VIEW_SHARE = 0.5;

/** Long edge of every map view sent to the Game Master. Current models read
 * images up to 2,576 px on the long edge (older ones are scaled down by the
 * API), and small room numbers and door marks need the detail. */
const VIEW_LONG_EDGE = 2400;

/** Margin around a region view, as a share of the page, so the rooms asked
 * for aren't cut off at the edge and approximate positions are absorbed. */
const REGION_MARGIN = 0.08;

/** Smallest region view, as a share of the page's long edge. */
const REGION_MIN_SHARE = 0.3;

export interface MapPoint {
  /** 0 = left edge, 1 = right edge of the page. */
  x: number;
  /** 0 = top edge, 1 = bottom edge of the page. */
  y: number;
}

export interface MapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapView {
  base64: string;
  /** PNG: printed maps are line art, and JPEG blurs small numbers and door marks. */
  mediaType: 'image/png';
  /** The map's printed legend, cut from the same page, when its place is known. */
  legend?: MapView;
}

function mapImageFolder(userId: string, campaignId: string, fileName: string): string {
  return `${userId}/map-images/${campaignId}/${fileName}`;
}

export function mapImagePath(userId: string, campaignId: string, fileName: string, pageNumber: number): string {
  return `${mapImageFolder(userId, campaignId, fileName)}/page-${pageNumber}.png`;
}

/**
 * Saves (replaces) one map page's image, the PNG it was rendered as: for
 * printed map line art PNG is smaller than JPEG (about 0.9 MB against 1.6 MB
 * for a full Silver Princess level) and loses no detail.
 */
export async function saveMapPageImage(
  supabase: SupabaseClient,
  path: string,
  png: Buffer
): Promise<void> {
  // Remove first: the bucket has no update policy, so an upsert can't overwrite.
  await supabase.storage.from(MODULE_BUCKET).remove([path]);
  forgetViews(path);
  const { error } = await supabase.storage
    .from(MODULE_BUCKET)
    .upload(path, png, { contentType: 'image/png' });
  if (error) throw new Error(`Failed to save the map image: ${error.message}`);
}

/** Removes a file's saved map images, all of them or all but keepPages. */
export async function deleteMapImages(
  supabase: SupabaseClient,
  userId: string,
  campaignId: string,
  fileName: string,
  keepPages: number[] = []
): Promise<void> {
  const folder = mapImageFolder(userId, campaignId, fileName);
  forgetViews(`${folder}/`);
  const { data } = await supabase.storage.from(MODULE_BUCKET).list(folder);
  const keep = new Set(keepPages.map((page) => `page-${page}.png`));
  const paths = (data ?? [])
    .filter((f) => f.id !== null && !keep.has(f.name))
    .map((f) => `${folder}/${f.name}`);
  if (paths.length > 0) await supabase.storage.from(MODULE_BUCKET).remove(paths);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The crop rectangle for a room view, kept inside the image. */
export function roomViewRect(width: number, height: number, point: MapPoint): MapRect {
  const side = Math.round(Math.max(width, height) * ROOM_VIEW_SHARE);
  const cropWidth = Math.min(side, width);
  const cropHeight = Math.min(side, height);
  const centreX = clamp(point.x, 0, 1) * width;
  const centreY = clamp(point.y, 0, 1) * height;
  return {
    x: Math.round(clamp(centreX - cropWidth / 2, 0, width - cropWidth)),
    y: Math.round(clamp(centreY - cropHeight / 2, 0, height - cropHeight)),
    width: cropWidth,
    height: cropHeight,
  };
}

/**
 * The crop rectangle that holds every given point, with a margin, at least
 * REGION_MIN_SHARE of the long edge on each side, and kept inside the image.
 */
export function regionViewRect(width: number, height: number, points: MapPoint[]): MapRect {
  const xs = points.map((p) => clamp(p.x, 0, 1));
  const ys = points.map((p) => clamp(p.y, 0, 1));
  const minSide = Math.max(width, height) * REGION_MIN_SHARE;
  const span = (lo: number, hi: number, size: number) => {
    const length = Math.min(size, Math.max(minSide, (hi - lo + 2 * REGION_MARGIN) * size));
    const centre = ((lo + hi) / 2) * size;
    const start = clamp(centre - length / 2, 0, size - length);
    return { start: Math.round(start), length: Math.round(length) };
  };
  const h = span(Math.min(...xs), Math.max(...xs), width);
  const v = span(Math.min(...ys), Math.max(...ys), height);
  return { x: h.start, y: v.start, width: h.length, height: v.length };
}

/** A box on the page as shares of its size (0-1 from the top-left), e.g. where the legend is printed. */
export interface MapBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A page box in pixels, slightly enlarged so a legend's edge isn't cut, kept inside the image. */
export function boxRect(width: number, height: number, box: MapBox): MapRect {
  const pad = 0.01;
  const x0 = clamp(box.x - pad, 0, 1);
  const y0 = clamp(box.y - pad, 0, 1);
  const x1 = clamp(box.x + box.width + pad, 0, 1);
  const y1 = clamp(box.y + box.height + pad, 0, 1);
  return {
    x: Math.round(x0 * width),
    y: Math.round(y0 * height),
    width: Math.max(1, Math.round((x1 - x0) * width)),
    height: Math.max(1, Math.round((y1 - y0) * height)),
  };
}

/**
 * The red ring that marks a room's number on a view, in the view's own pixels:
 * the point's place inside the crop, scaled, with a radius of 3% of the view's
 * long edge (at least 14 px). Null when the point falls outside the crop.
 */
export function markRing(
  rect: MapRect,
  scale: number,
  imageWidth: number,
  imageHeight: number,
  point: MapPoint
): { cx: number; cy: number; radius: number } | null {
  const px = clamp(point.x, 0, 1) * imageWidth;
  const py = clamp(point.y, 0, 1) * imageHeight;
  if (px < rect.x || py < rect.y || px > rect.x + rect.width || py > rect.y + rect.height) return null;
  const radius = Math.max(14, Math.round(Math.max(rect.width, rect.height) * scale * 0.03));
  return { cx: (px - rect.x) * scale, cy: (py - rect.y) * scale, radius };
}

export interface ViewOptions {
  /** Draw a red ring around this point (a room's number), so the model knows which room is meant. */
  mark?: MapPoint | null;
}

/** One crop of a loaded page image as a PNG view. */
export async function viewOf(image: Image, rect: MapRect, options: ViewOptions = {}): Promise<MapView> {
  const scale = Math.min(1, VIEW_LONG_EDGE / Math.max(rect.width, rect.height));
  const canvas = createCanvas(Math.round(rect.width * scale), Math.round(rect.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
  const ring = options.mark ? markRing(rect, scale, image.width, image.height, options.mark) : null;
  if (ring) {
    ctx.strokeStyle = 'rgba(220, 20, 20, 0.9)';
    ctx.lineWidth = Math.max(3, Math.round(ring.radius / 6));
    ctx.beginPath();
    ctx.arc(ring.cx, ring.cy, ring.radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  const png = await canvas.encode('png');
  return { base64: png.toString('base64'), mediaType: 'image/png' };
}

/** A saved map page image, loaded for cropping; null when it's missing or can't be read. */
export async function loadPageImage(supabase: SupabaseClient, path: string): Promise<Image | null> {
  try {
    const { data, error } = await supabase.storage.from(MODULE_BUCKET).download(path);
    if (error || !data) return null;
    return await loadImage(Buffer.from(await data.arrayBuffer()));
  } catch (err) {
    console.warn('[map-images] Failed to load a map image:', err);
    return null;
  }
}

export interface LoadMapViewOptions {
  /** Where the map's legend is printed; when given, a crop of it comes back as view.legend. */
  legend?: MapBox | null;
  /** Ring this point (the party's room number) on the view. */
  mark?: MapPoint | null;
}

/**
 * A view of a saved map page: a zoomed crop around one point, a crop holding
 * several points, or the whole page when there are none, plus a crop of the
 * map's legend when its place is known. Null when the page has no saved image
 * (scanned before images were saved) or it can't be loaded.
 */
export async function loadMapView(
  supabase: SupabaseClient,
  path: string,
  around: MapPoint | MapPoint[] | null,
  options: LoadMapViewOptions = {}
): Promise<MapView | null> {
  // The same view is asked for turn after turn while the party stays put:
  // reuse it rather than downloading and cropping the page again. The path
  // holds the owner's folder, so a view is only ever reused for its own owner.
  const key = JSON.stringify([path, around, options.legend ?? null, options.mark ?? null]);
  const cached = viewCache.get(key);
  if (cached && Date.now() - cached.at < VIEW_CACHE_MS) return cached.view;

  // A view rendered while its page was being replaced or deleted is used for
  // this turn but not kept, so the old picture can't come back afterwards.
  const generation = cacheGeneration;
  const view = await renderMapView(supabase, path, around, options);
  if (view && generation === cacheGeneration) {
    viewCache.delete(key); // re-added at the back, the newest
    if (viewCache.size >= VIEW_CACHE_MAX) viewCache.delete(viewCache.keys().next().value!);
    viewCache.set(key, { view, at: Date.now() });
  }
  return view;
}

/**
 * Finished map views reused briefly, so back-to-back turns in the same room
 * skip the download and crop. Kept short: a re-scan or deleted upload clears
 * this server's copies at once, but other server instances keep theirs until
 * they expire.
 */
const viewCache = new Map<string, { view: MapView; at: number }>();
const VIEW_CACHE_MS = 3 * 60 * 1000;
/** A few MB each; enough for a handful of parties in play at once. */
const VIEW_CACHE_MAX = 8;
/** Bumped whenever page images change, so a render that started before isn't cached. */
let cacheGeneration = 0;

/** Forgets cached views of pages whose image path starts with `prefix` (one page, or a whole file's folder). */
function forgetViews(prefix: string): void {
  cacheGeneration += 1;
  for (const key of viewCache.keys()) {
    const path = (JSON.parse(key) as unknown[])[0];
    if (typeof path === 'string' && path.startsWith(prefix)) viewCache.delete(key);
  }
}

async function renderMapView(
  supabase: SupabaseClient,
  path: string,
  around: MapPoint | MapPoint[] | null,
  options: LoadMapViewOptions
): Promise<MapView | null> {
  const image = await loadPageImage(supabase, path);
  if (!image) return null;
  try {
    const points = around === null ? [] : Array.isArray(around) ? around : [around];
    const rect: MapRect =
      points.length === 0
        ? { x: 0, y: 0, width: image.width, height: image.height }
        : points.length === 1
          ? roomViewRect(image.width, image.height, points[0])
          : regionViewRect(image.width, image.height, points);
    const view = await viewOf(image, rect, { mark: options.mark });
    if (options.legend) {
      view.legend = await viewOf(image, boxRect(image.width, image.height, options.legend));
    }
    return view;
  } catch (err) {
    console.warn('[map-images] Failed to load a map view:', err);
    return null;
  }
}
