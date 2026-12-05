// lib/security/client-error.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_BUDGET_MESSAGE, UserFacingError, clientErrorMessage, isApiBudgetError } from './client-error';

const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

describe('isApiBudgetError', () => {
  it('recognises a reached usage limit or empty credit balance', () => {
    expect(isApiBudgetError(apiError(400, 'You have reached your specified API usage limits.'))).toBe(true);
    expect(isApiBudgetError(apiError(400, 'Your credit balance is too low to access the Anthropic API.'))).toBe(true);
    expect(isApiBudgetError(apiError(429, 'Workspace spend limit reached'))).toBe(true);
  });

  it('leaves ordinary failures alone', () => {
    expect(isApiBudgetError(apiError(500, 'Internal server error'))).toBe(false);
    expect(isApiBudgetError(apiError(429, 'Number of request tokens has exceeded your per-minute rate limit'))).toBe(false);
    expect(isApiBudgetError(new Error('usage limit'))).toBe(false);
    expect(isApiBudgetError(null)).toBe(false);
  });

  it('turns a budget error into the spending-limit message', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(clientErrorMessage(apiError(400, 'credit balance is too low'), 'Failed', 'test')).toBe(API_BUDGET_MESSAGE);
  });
});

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
