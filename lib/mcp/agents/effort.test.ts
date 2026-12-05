// lib/mcp/agents/effort.test.ts
import { describe, expect, it } from 'vitest';

import { effortFromEnv } from './effort';

describe('effortFromEnv', () => {
  it('defaults to low, for a quick first word', () => {
    expect(effortFromEnv(undefined)).toBe('low');
    expect(effortFromEnv('')).toBe('low');
  });

  it('accepts low, medium and high in any case', () => {
    expect(effortFromEnv('Medium')).toBe('medium');
    expect(effortFromEnv(' HIGH ')).toBe('high');
  });

  it('ignores anything else rather than sending a value the API rejects', () => {
    expect(effortFromEnv('max')).toBe('low');
    expect(effortFromEnv('fast')).toBe('low');
  });
});
