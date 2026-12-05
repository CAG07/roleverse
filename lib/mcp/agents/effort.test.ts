// lib/mcp/agents/effort.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentOutputConfig, effortFromEnv, gameMasterOutputConfig } from './effort';

describe('agent effort defaults', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('keeps the Game Master at medium for map reading, and the other agents at low', () => {
    vi.stubEnv('ANTHROPIC_GM_EFFORT', '');
    vi.stubEnv('ANTHROPIC_AGENT_EFFORT', '');
    expect(gameMasterOutputConfig()).toEqual({ effort: 'medium' });
    expect(agentOutputConfig()).toEqual({ effort: 'low' });
  });

  it('follows the Vercel settings when given', () => {
    vi.stubEnv('ANTHROPIC_GM_EFFORT', 'high');
    vi.stubEnv('ANTHROPIC_AGENT_EFFORT', 'medium');
    expect(gameMasterOutputConfig()).toEqual({ effort: 'high' });
    expect(agentOutputConfig()).toEqual({ effort: 'medium' });
  });
});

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
