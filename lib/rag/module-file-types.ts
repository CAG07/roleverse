// lib/rag/module-file-types.ts
// Which Modules & Files uploads hold maps, shared by the upload panel and the
// map-reading routes. PDFs are checked page by page for maps; an uploaded
// image (PNG, JPG or GIF) is one map, named after its file.

export const IMAGE_MAP_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif'];
export const IMAGE_MAP_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif'];

export function isPdfFile(name: string): boolean {
  return name.toLowerCase().endsWith('.pdf');
}

export function isImageMapFile(name: string): boolean {
  const lower = name.toLowerCase();
  return IMAGE_MAP_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** True for uploads whose maps are read: PDFs and map images. */
export function hasMapsToRead(name: string): boolean {
  return isPdfFile(name) || isImageMapFile(name);
}

/**
 * The map name an uploaded image is known by: its file name without the
 * upload's time prefix or extension, with underscores read as spaces
 * ("1733400000000-Level_4_Tower_Top.png" → "Level 4 Tower Top").
 */
export function mapNameFromFile(storageName: string): string {
  return storageName
    .replace(/^\d+-/, '')
    .replace(/\.[A-Za-z0-9]+$/, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
