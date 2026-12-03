// lib/security/safe-redirect.ts
// Keeps a user-supplied "where to go next" value on this site.

/**
 * Returns `next` when it is a path on this site ("/campaigns/123"), or
 * `fallback` otherwise. Rejects anything that a browser could read as another
 * host once appended to ours, such as "@evil.example", "//evil.example" or
 * "/\evil.example".
 */
export function safeRedirectPath(next: string | null, fallback = '/dashboard'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) {
    return fallback;
  }
  // Control characters (tabs, newlines) are stripped by URL parsers and can
  // turn "/\t/evil.example" into "//evil.example".
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback;
  return next;
}
