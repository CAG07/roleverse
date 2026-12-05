// lib/mcp/agents/game-master-messages.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The module reads its model at load time; any value works for these tests.
  process.env.ANTHROPIC_MODEL ??= 'test-model';
});
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { MAX_TOOL_ROUNDS, buildGameMasterMessages, toolChoiceAfterRounds } from './game-master';

describe('toolChoiceAfterRounds', () => {
  it('allows tools until the rounds are used up, then requires an answer', () => {
    expect(toolChoiceAfterRounds(0)).toEqual({});
    expect(toolChoiceAfterRounds(MAX_TOOL_ROUNDS - 1)).toEqual({});
    expect(toolChoiceAfterRounds(MAX_TOOL_ROUNDS)).toEqual({ tool_choice: { type: 'none' } });
  });
});

const history = [
  { role: 'user' as const, content: 'I enter the tavern.' },
  { role: 'assistant' as const, content: '[Game Master] Smoke hangs low over the bar.' },
];

describe('buildGameMasterMessages', () => {
  it('keeps earlier history unchanged and marks the last message for caching', () => {
    const messages = buildGameMasterMessages(history, 'reference', 'I order an ale.');
    expect(messages[0]).toEqual({ role: 'user', content: 'I enter the tavern.' });
    expect(messages[1]).toEqual({
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: '[Game Master] Smoke hangs low over the bar.',
          cache_control: { type: 'ephemeral' },
        },
      ],
    });
  });

  it("puts this turn's reference material, cached for a tool follow-up, in front of the player's message", () => {
    const messages = buildGameMasterMessages(history, 'reference', 'I order an ale.');
    expect(messages).toHaveLength(3);
    expect(messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'reference' },
        { type: 'text', text: 'I order an ale.', cache_control: { type: 'ephemeral' } },
      ],
    });
  });

  it('keeps a map picture with the message', () => {
    const image = {
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'abc' },
    };
    const userContent = [image, { type: 'text' as const, text: 'I go north.' }];
    const [message] = buildGameMasterMessages([], 'reference', userContent);
    expect(message.content).toEqual([
      { type: 'text', text: 'reference' },
      image,
      { type: 'text', text: 'I go north.', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('sends the message alone when there is no reference material', () => {
    expect(buildGameMasterMessages([], '', 'Hello')).toEqual([{ role: 'user', content: 'Hello' }]);
  });
});
