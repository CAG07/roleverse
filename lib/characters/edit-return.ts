// lib/characters/edit-return.ts
// Where the character edit page goes back to: the campaign's session when it
// was opened from there (?returnTo=session), otherwise the character's page.
// Only that fixed value is honoured, never a URL from the query string, so it
// can't send anyone off-site.

export type EditReturn = 'session' | null;

export function parseEditReturn(value: string | string[] | undefined): EditReturn {
  return value === 'session' ? 'session' : null;
}

export function editReturnPath(
  campaignId: string,
  characterId: string,
  returnTo: EditReturn
): string {
  return returnTo === 'session'
    ? `/campaigns/${campaignId}/session`
    : `/campaigns/${campaignId}/characters/${characterId}`;
}

/** The edit page's address, coming back to the session when asked. */
export function editCharacterHref(
  campaignId: string,
  characterId: string,
  returnTo: EditReturn = null
): string {
  const base = `/campaigns/${campaignId}/characters/${characterId}/edit`;
  return returnTo ? `${base}?returnTo=${returnTo}` : base;
}
