// lib/characters/portrait-helpers.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn() }));

import { editCharacterHref, editReturnPath, parseEditReturn } from './edit-return';
import { initialsOf } from './initials';
import { portraitFormatOf, portraitPathOf } from './portrait';

describe('initialsOf', () => {
  it('takes the first letter of each word, at most two', () => {
    expect(initialsOf('Ruger the Bold')).toBe('Rt');
    expect(initialsOf('Aleena')).toBe('A');
  });
});

describe('edit return', () => {
  it('returns to the session only for the fixed value', () => {
    expect(parseEditReturn('session')).toBe('session');
    expect(parseEditReturn('https://example.com')).toBeNull();
    expect(parseEditReturn(['session'])).toBeNull();
    expect(parseEditReturn(undefined)).toBeNull();
  });

  it('builds the paths', () => {
    expect(editReturnPath('c1', 'p1', 'session')).toBe('/campaigns/c1/session');
    expect(editReturnPath('c1', 'p1', null)).toBe('/campaigns/c1/characters/p1');
    expect(editCharacterHref('c1', 'p1', 'session')).toBe(
      '/campaigns/c1/characters/p1/edit?returnTo=session'
    );
    expect(editCharacterHref('c1', 'p1')).toBe('/campaigns/c1/characters/p1/edit');
  });
});

describe('portraitPathOf', () => {
  it('reads the storage path from a portrait URL', () => {
    expect(
      portraitPathOf(
        'https://x.supabase.co/storage/v1/object/public/character-avatars/u1/p1/123.jpg'
      )
    ).toBe('u1/p1/123.jpg');
  });

  it('ignores other URLs and path tricks', () => {
    expect(portraitPathOf('https://example.com/u1/p1.jpg')).toBeNull();
    expect(
      portraitPathOf('https://x.supabase.co/storage/v1/object/public/character-avatars/../x')
    ).toBeNull();
    expect(portraitPathOf(null)).toBeNull();
  });
});

describe('portrait handling edge cases', () => {
  it('ignores a malformed address instead of throwing', () => {
    expect(
      portraitPathOf('https://x.supabase.co/storage/v1/object/public/character-avatars/u1/1.jpg%')
    ).toBeNull();
  });

  it('keeps transparency for formats that can have it', () => {
    expect(portraitFormatOf('image/png')).toEqual({ type: 'image/png', extension: 'png' });
    expect(portraitFormatOf('image/webp')).toEqual({ type: 'image/png', extension: 'png' });
    expect(portraitFormatOf('image/jpeg')).toEqual({ type: 'image/jpeg', extension: 'jpg' });
  });
});
