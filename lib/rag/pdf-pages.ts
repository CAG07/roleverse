// lib/rag/pdf-pages.ts
// Renders module PDF pages, and uploaded map images, to images for map
// detection and map reading (see lib/rag/map-vision.ts).
//
// Uses unpdf — a pure JS/WASM PDF.js build with no native system executable
// dependency (unlike Poppler/Ghostscript-based tools such as pdftoppm, which
// are not reliably present in a serverless environment). Page rendering and
// tile cropping use @napi-rs/canvas, which ships prebuilt native bindings as
// an npm package rather than shelling out to a system binary, so it works on
// Vercel.
//
// Detection used to pick pages by how little text they had, which missed a
// map printed beside its room key and scans whose text layer picked up the
// map's numbers. Every page is now shown to Claude as a small thumbnail
// instead, and Claude decides which pages are maps (classifyMapPages).

import './pdf-polyfills';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { UserFacingError } from '@/lib/security/client-error';

/** Long edge of a classification thumbnail — about 350 visual tokens per page. */
const THUMBNAIL_LONG_EDGE = 512;

/** Long edge of the full map page sent for reading — the highest resolution
 * current Claude models read without downscaling. */
const MAP_LONG_EDGE = 2576;

/** Long edge of the render the zoomed tiles are cut from. Each tile covers a
 * little over half the page in each direction, so tiles come out near
 * MAP_LONG_EDGE — roughly twice the detail of the full-page image, which is
 * what small room numbers and door symbols need. */
const TILE_SOURCE_LONG_EDGE = 4400;

/** How far neighbouring tiles overlap, as a share of the page, so a number on
 * a tile boundary is whole in at least one tile. */
const TILE_OVERLAP = 0.1;

export interface PageImage {
  pageNumber: number;
  pngBase64: string;
}

export interface MapPageImages {
  pageNumber: number;
  fullPagePngBase64: string;
  tiles: { position: string; pngBase64: string }[];
  /** The high-resolution render the tiles were cut from; saved for map views in play. */
  sourcePng: Buffer;
}

async function renderAtLongEdge(
  pdf: Awaited<ReturnType<typeof getDocumentProxy>>,
  pageNumber: number,
  longEdge: number
): Promise<Buffer> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const scale = longEdge / Math.max(viewport.width, viewport.height);
  // unpdf needs the canvas module passed in explicitly under Node; without it
  // every render throws. That is why no map page was ever read before this fix.
  const rendered = await renderPageAsImage(pdf, pageNumber, {
    scale,
    toDataURL: false,
    canvasImport: () => import('@napi-rs/canvas'),
  });
  return Buffer.from(rendered);
}

/** One small thumbnail per page, in page order. */
export async function renderPageThumbnails(fileBuffer: Buffer): Promise<PageImage[]> {
  const pdf = await getDocumentProxy(new Uint8Array(fileBuffer));
  const thumbnails: PageImage[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const png = await renderAtLongEdge(pdf, pageNumber, THUMBNAIL_LONG_EDGE);
    thumbnails.push({ pageNumber, pngBase64: png.toString('base64') });
  }
  return thumbnails;
}

/** Largest uploaded map image read, in pixels (about 7000×7000); decoding takes about 4 bytes a pixel. */
const MAX_IMAGE_PIXELS = 50_000_000;

/**
 * An image's width and height from its header (PNG, GIF or JPEG), without
 * decoding it. Null when the format isn't recognised.
 */
export function imageDimensions(buf: Buffer): { width: number; height: number } | null {
  // PNG: signature, then the IHDR chunk with width and height.
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF: "GIF8", then the logical screen width and height.
  if (buf.length >= 10 && buf.toString('ascii', 0, 4) === 'GIF8') {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // JPEG: walk the segments to the start-of-frame, which holds the size.
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) return null;
      const marker = buf[offset + 1];
      const length = buf.readUInt16BE(offset + 2);
      const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isStartOfFrame) return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) };
      offset += 2 + length;
    }
  }
  return null;
}

/** How many pages a PDF has. */
export async function pdfPageCount(fileBuffer: Buffer): Promise<number> {
  return (await getDocumentProxy(new Uint8Array(fileBuffer))).numPages;
}

/** The full page plus four overlapping zoomed tiles (2×2) of one map page. */
export async function renderMapPage(fileBuffer: Buffer, pageNumber: number): Promise<MapPageImages> {
  const pdf = await getDocumentProxy(new Uint8Array(fileBuffer));
  if (pageNumber < 1 || pageNumber > pdf.numPages) {
    throw new Error(`Page ${pageNumber} does not exist in this PDF.`);
  }
  return mapPageImages(await renderAtLongEdge(pdf, pageNumber, TILE_SOURCE_LONG_EDGE), pageNumber);
}

/**
 * An uploaded map image (PNG, JPG or GIF; a GIF's first frame) prepared like a
 * PDF map page: scaled to the same source size, small images scaled up, so
 * the full view and tiles match what a PDF page gets. It is page 1.
 */
export async function renderImageMap(fileBuffer: Buffer): Promise<MapPageImages> {
  // Checked from the file header before decoding: a huge image would use up
  // the server's memory while decoding and end the request without a result.
  const size = imageDimensions(fileBuffer);
  if (size && size.width * size.height > MAX_IMAGE_PIXELS) {
    throw new UserFacingError(
      `This image is too large to read (${size.width}×${size.height} pixels). Save it at a smaller size, ` +
        'for example 6000 pixels on its longest side, and upload it again.'
    );
  }
  let image;
  try {
    image = await loadImage(fileBuffer);
  } catch {
    throw new UserFacingError('This image could not be read. Save it as a PNG and upload it again.');
  }
  const scale = TILE_SOURCE_LONG_EDGE / Math.max(image.width, image.height);
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  // White behind transparent areas, so a transparent map reads as printed.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return mapPageImages(await canvas.encode('png'), 1);
}

async function mapPageImages(sourcePng: Buffer, pageNumber: number): Promise<MapPageImages> {
  const source = await loadImage(sourcePng);

  const fullScale = MAP_LONG_EDGE / Math.max(source.width, source.height);
  const full = createCanvas(Math.round(source.width * fullScale), Math.round(source.height * fullScale));
  full.getContext('2d').drawImage(source, 0, 0, full.width, full.height);

  const tileWidth = Math.round(source.width * (0.5 + TILE_OVERLAP / 2));
  const tileHeight = Math.round(source.height * (0.5 + TILE_OVERLAP / 2));
  const tileScale = Math.min(1, MAP_LONG_EDGE / Math.max(tileWidth, tileHeight));
  const tiles: MapPageImages['tiles'] = [];
  for (const [row, y] of [0, source.height - tileHeight].entries()) {
    for (const [col, x] of [0, source.width - tileWidth].entries()) {
      const tile = createCanvas(Math.round(tileWidth * tileScale), Math.round(tileHeight * tileScale));
      tile.getContext('2d').drawImage(source, x, y, tileWidth, tileHeight, 0, 0, tile.width, tile.height);
      tiles.push({
        position: `${row === 0 ? 'top' : 'bottom'} ${col === 0 ? 'left' : 'right'}`,
        pngBase64: tile.toBuffer('image/png').toString('base64'),
      });
    }
  }

  return {
    pageNumber,
    fullPagePngBase64: full.toBuffer('image/png').toString('base64'),
    tiles,
    sourcePng,
  };
}
