// lib/security/safe-redirect.test.ts
import { describe, expect, it } from 'vitest';

import { safeRedirectPath } from './safe-redirect';

describe('safeRedirectPath', () => {
  it('keeps paths on this site', () => {
    expect(safeRedirectPath('/campaigns/123?tab=npcs')).toBe('/campaigns/123?tab=npcs');
    expect(safeRedirectPath('/')).toBe('/');
  });

  it('falls back when nothing is given', () => {
    expect(safeRedirectPath(null)).toBe('/dashboard');
    expect(safeRedirectPath('')).toBe('/dashboard');
  });

  it('refuses values that would point at another host', () => {
    for (const next of [
      '@evil.example',
      'evil.example',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
    ]) {
      expect(safeRedirectPath(next)).toBe('/dashboard');
    }
  });
});
