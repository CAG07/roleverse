// lib/rag/map-image-path.ts
// Where a scanned map page's image is stored in the module bucket. Kept apart
// from lib/rag/map-images.ts (which renders images on the server) so the
// browser can use it too, for the session's player map.

export function mapImageFolder(userId: string, campaignId: string, fileName: string): string {
  return `${userId}/map-images/${campaignId}/${fileName}`;
}

export function mapImagePath(userId: string, campaignId: string, fileName: string, pageNumber: number): string {
  return `${mapImageFolder(userId, campaignId, fileName)}/page-${pageNumber}.png`;
}
