// lib/security/client-error.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UserFacingError, clientErrorMessage } from './client-error';

describe('clientErrorMessage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('passes through a message written for players', () => {
    expect(clientErrorMessage(new UserFacingError('No text found.'), 'Failed', 'test')).toBe('No text found.');
  });

  it('hides internal error text and logs it instead', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const internal = new Error('relation "campaign_embeddings" violates row-level security policy');
    expect(clientErrorMessage(internal, 'Failed to index file', 'ingest')).toBe('Failed to index file');
    expect(clientErrorMessage('a string', 'Failed', 'ingest')).toBe('Failed');
    expect(log).toHaveBeenCalledWith('[ingest]', internal);
  });
});
