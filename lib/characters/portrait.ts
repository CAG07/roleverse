// lib/characters/portrait.ts
// Character portraits: an image the player adds to a character sheet, shown
// in the sheet's circle and as the thumbnail in the session's Party boxes.
// Stored in the public 'character-avatars' bucket under the player's own
// folder (storage policies limit writes to it), with the public URL saved in
// characters.avatar_url. Written straight from the browser; RLS on
// characters limits the update to the character's owner.

import { createClient } from '@/lib/supabase/client';
import { resizeCoverImage } from '@/lib/images/resize-cover-image';

export const PORTRAIT_BUCKET = 'character-avatars';
/** Longest side of a stored portrait, in pixels. */
const PORTRAIT_MAX_DIMENSION = 512;
/** Largest image accepted before resizing. */
export const PORTRAIT_MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/** The storage path of a portrait from its public URL, or null when it isn't one of ours. */
export function portraitPathOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${PORTRAIT_BUCKET}/`;
  const at = url.indexOf(marker);
  if (at < 0) return null;
  const path = decodeURIComponent(url.slice(at + marker.length).split('?')[0]);
  return path && !path.includes('..') ? path : null;
}

async function removeStoredPortrait(url: string | null | undefined): Promise<void> {
  const path = portraitPathOf(url);
  if (!path) return;
  const { error } = await createClient().storage.from(PORTRAIT_BUCKET).remove([path]);
  if (error) console.warn('[portrait] Could not remove the previous image:', error.message);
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

  const image = await resizeCoverImage(file, PORTRAIT_MAX_DIMENSION);
  const path = `${user.id}/${characterId}/${Date.now()}.jpg`;
  const { error: uploadError } = await supabase.storage
    .from(PORTRAIT_BUCKET)
    .upload(path, image, { contentType: 'image/jpeg' });
  if (uploadError) throw new Error(`Could not upload the portrait: ${uploadError.message}`);

  const url = supabase.storage.from(PORTRAIT_BUCKET).getPublicUrl(path).data.publicUrl;
  const { error: updateError } = await supabase
    .from('characters')
    .update({ avatar_url: url })
    .eq('id', characterId);
  if (updateError) {
    await supabase.storage.from(PORTRAIT_BUCKET).remove([path]);
    throw new Error(`Could not save the portrait: ${updateError.message}`);
  }

  if (previousUrl && previousUrl !== url) await removeStoredPortrait(previousUrl);
  return url;
}

/** Clears a character's portrait and removes its image (best effort). */
export async function removeCharacterPortrait(
  characterId: string,
  previousUrl: string | null | undefined
): Promise<void> {
  const { error } = await createClient()
    .from('characters')
    .update({ avatar_url: null })
    .eq('id', characterId);
  if (error) throw new Error(`Could not remove the portrait: ${error.message}`);
  await removeStoredPortrait(previousUrl);
}
