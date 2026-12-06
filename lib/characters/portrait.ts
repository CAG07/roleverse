// lib/characters/portrait.ts
// Character portraits: an image the player adds to a character sheet, shown
// in the sheet's circle and as the thumbnail in the session's Party boxes.
// Stored in the public 'character-avatars' bucket under the player's own
// folder (storage policies limit writes to it), with the public URL saved in
// characters.avatar_url. Written straight from the browser; RLS on
// characters limits the update to the character's owner.

import { createClient } from '@/lib/supabase/client';

export const PORTRAIT_BUCKET = 'character-avatars';
/** Longest side of a stored portrait, in pixels. */
const PORTRAIT_MAX_DIMENSION = 512;
/** Largest image accepted before resizing. */
export const PORTRAIT_MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

/** The storage path of a portrait from its public URL, or null when it isn't one of ours. */
export function portraitPathOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${PORTRAIT_BUCKET}/`;
  const at = url.indexOf(marker);
  if (at < 0) return null;
  let path: string;
  try {
    path = decodeURIComponent(url.slice(at + marker.length).split('?')[0]);
  } catch {
    return null; // a malformed address: nothing of ours to remove
  }
  return path && !path.includes('..') ? path : null;
}

/**
 * How a portrait is stored: a format that can be transparent (PNG, WebP, GIF)
 * stays transparent as PNG, so token art keeps its background; anything else
 * becomes JPEG, which is smaller.
 */
export function portraitFormatOf(fileType: string): {
  type: 'image/png' | 'image/jpeg';
  extension: string;
} {
  return ['image/png', 'image/webp', 'image/gif'].includes(fileType)
    ? { type: 'image/png', extension: 'png' }
    : { type: 'image/jpeg', extension: 'jpg' };
}

/** Browser-only: scales the image to fit PORTRAIT_MAX_DIMENSION, keeping transparency where the format can. */
async function resizePortrait(file: File, type: 'image/png' | 'image/jpeg'): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, PORTRAIT_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode image'))),
        type,
        type === 'image/jpeg' ? JPEG_QUALITY : undefined
      );
    });
  } finally {
    bitmap.close();
  }
}

async function removeStoredPortrait(url: string | null | undefined): Promise<void> {
  const path = portraitPathOf(url);
  if (!path) return;
  const { error } = await createClient().storage.from(PORTRAIT_BUCKET).remove([path]);
  if (error) console.warn('[portrait] Could not remove the previous image:', error.message);
}

/** Saves avatar_url on the character; fails when no row was updated (deleted, or not the owner's). */
async function saveAvatarUrl(characterId: string, url: string | null): Promise<void> {
  const { data, error } = await createClient()
    .from('characters')
    .update({ avatar_url: url })
    .eq('id', characterId)
    .select('id');
  if (error) throw new Error(`Could not save the portrait: ${error.message}`);
  if (!data || data.length === 0)
    throw new Error('Could not save the portrait: the character was not found.');
}

/**
 * Resizes and uploads a portrait, saves it on the character, then removes the
 * one it replaced (best effort). Returns the new public URL.
 */
export async function setCharacterPortrait(
  characterId: string,
  file: File,
  previousUrl: string | null | undefined
): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image file.');
  if (file.size > PORTRAIT_MAX_UPLOAD_BYTES)
    throw new Error('That image is too large (15 MB at most).');

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error('You need to be signed in to add a portrait.');

  const format = portraitFormatOf(file.type);
  const image = await resizePortrait(file, format.type);
  const path = `${user.id}/${characterId}/${Date.now()}.${format.extension}`;
  const { error: uploadError } = await supabase.storage
    .from(PORTRAIT_BUCKET)
    .upload(path, image, { contentType: format.type });
  if (uploadError) throw new Error(`Could not upload the portrait: ${uploadError.message}`);

  const url = supabase.storage.from(PORTRAIT_BUCKET).getPublicUrl(path).data.publicUrl;
  try {
    await saveAvatarUrl(characterId, url);
  } catch (err) {
    await supabase.storage.from(PORTRAIT_BUCKET).remove([path]);
    throw err;
  }

  if (previousUrl && previousUrl !== url) await removeStoredPortrait(previousUrl);
  return url;
}

/** Clears a character's portrait and removes its image (best effort). */
export async function removeCharacterPortrait(
  characterId: string,
  previousUrl: string | null | undefined
): Promise<void> {
  await saveAvatarUrl(characterId, null);
  await removeStoredPortrait(previousUrl);
}
