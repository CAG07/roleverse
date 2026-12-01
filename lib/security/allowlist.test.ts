// lib/security/allowlist.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isEmailAllowed, parseAllowedEmails } from './allowlist';

afterEach(() => vi.restoreAllMocks());

describe('parseAllowedEmails', () => {
  it('trims, lower-cases and drops blank entries', () => {
    expect(parseAllowedEmails(' A@x.com, ,b@Y.com,')).toEqual(['a@x.com', 'b@y.com']);
  });

  it('treats unset as an empty list', () => {
    expect(parseAllowedEmails(undefined)).toEqual([]);
  });
});

describe('isEmailAllowed', () => {
  const list = 'owner@example.com, Guest@Example.com';

  it('allows a listed email, ignoring case and spaces', () => {
    expect(isEmailAllowed('owner@example.com', list, 'production')).toBe(true);
    expect(isEmailAllowed(' GUEST@example.COM ', list, 'production')).toBe(true);
  });

  it('denies an unlisted email', () => {
    expect(isEmailAllowed('stranger@example.com', list, 'production')).toBe(false);
  });

  it('denies a user with no email when a list is set', () => {
    expect(isEmailAllowed(undefined, list, 'production')).toBe(false);
    expect(isEmailAllowed('', list, 'production')).toBe(false);
  });

  it('denies everyone in production when the list is unset or blank', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(isEmailAllowed('owner@example.com', undefined, 'production')).toBe(false);
    expect(isEmailAllowed('owner@example.com', '  ,  ', 'production')).toBe(false);
  });

  it('allows everyone outside production when the list is unset', () => {
    expect(isEmailAllowed('anyone@example.com', undefined, 'development')).toBe(true);
    expect(isEmailAllowed('anyone@example.com', '', 'test')).toBe(true);
  });
});
