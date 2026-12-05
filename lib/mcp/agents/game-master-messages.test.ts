// lib/mcp/agents/game-master-messages.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The module reads its model at load time; any value works for these tests.
  process.env.ANTHROPIC_MODEL ??= 'test-model';
});
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import {
  MAX_TOOL_ROUNDS,
  buildGameMasterMessages,
  earlyEndEntry,
  resultsAllowEarlyEnd,
  toolChoiceAfterRounds,
} from './game-master';

type Block = Parameters<typeof earlyEndEntry>[0][number];
const text = (t: string): Block => ({ type: 'text', text: t, citations: null }) as Block;
const tool = (name: string, input: object, id = name): Block =>
  ({ type: 'tool_use', id, name, input }) as Block;
const ENTRY = '12. This hexagonal room is decorated with a mosaic of a silver dragon.';
const REPLY =
  'You step through the archway into a hexagonal chamber. Underfoot, a mosaic shows a silver ' +
  'dragon coiled around a great tower, its scales picked out in pale tiles. Dust lies thick on ' +
  'the floor, and the air is still and cold. Two doors lead on, east and north.';
const DESCRIBED = { mapLabel: 'Entrance Level (EL)', entries: { '12': ENTRY } };

describe('earlyEndEntry', () => {
  it('ends a finished reply that records a move to a described connected room at its end', () => {
    expect(
      earlyEndEntry(
        [text(REPLY), tool('updateLocation', { location_label: 'room 12', room_key: '12' })],
        DESCRIBED
      )
    ).toBe(ENTRY);
  });

  it("doesn't take a transition paragraph, or flags alone, for a finished reply", () => {
    const transition =
      'You gather your gear, check your torches, and push the heavy oak door open. It groans on ' +
      'rusted hinges as you step into the darkness beyond. The air changes at once, colder and ' +
      'stiller, and your footsteps echo away from you.';
    expect(
      earlyEndEntry(
        [text(transition), tool('updateLocation', { location_label: 'x', room_key: '12' })],
        DESCRIBED
      )
    ).toBeUndefined();
    expect(
      earlyEndEntry([text(REPLY), tool('flagNpc', { name: 'Ruger' })], DESCRIBED)
    ).toBeUndefined();
  });

  it('makes the second call otherwise', () => {
    const move = (input: object) => [
      text(REPLY),
      tool('updateLocation', { location_label: 'x', ...input }),
    ];
    // Not a described neighbour, another level, beside a room, another map.
    expect(earlyEndEntry(move({ room_key: '14' }), DESCRIBED)).toBeUndefined();
    expect(earlyEndEntry(move({ room_key: '12', level_change: true }), DESCRIBED)).toBeUndefined();
    expect(earlyEndEntry(move({ room_key: '12', beside_room: true }), DESCRIBED)).toBeUndefined();
    expect(
      earlyEndEntry(move({ room_key: '12', map_label: 'Upper Level (UL)' }), DESCRIBED)
    ).toBeUndefined();
    expect(earlyEndEntry(move({ room_key: '12' }), null)).toBeUndefined();
    // A preamble, an unfinished reply, text after the tool, a tool that returns something to use.
    expect(
      earlyEndEntry(
        [text('You head east.'), tool('updateLocation', { location_label: 'x', room_key: '12' })],
        DESCRIBED
      )
    ).toBeUndefined();
    expect(
      earlyEndEntry(
        [
          text(`${REPLY} and then`),
          tool('updateLocation', { location_label: 'x', room_key: '12' }),
        ],
        DESCRIBED
      )
    ).toBeUndefined();
    expect(
      earlyEndEntry([text(REPLY), tool('flagHpChange', {}), text(REPLY)], DESCRIBED)
    ).toBeUndefined();
    expect(earlyEndEntry([text(REPLY), tool('viewMap', {})], DESCRIBED)).toBeUndefined();
  });
});

describe('resultsAllowEarlyEnd', () => {
  const move = tool('updateLocation', {}, 't1') as Parameters<
    typeof resultsAllowEarlyEnd
  >[0][number];
  const result = (content: unknown, is_error = false) => ({
    type: 'tool_result' as const,
    tool_use_id: 't1',
    content: typeof content === 'string' ? content : JSON.stringify(content),
    ...(is_error ? { is_error } : {}),
  });

  it('allows a saved move with nothing to correct', () => {
    expect(resultsAllowEarlyEnd([move], [result({ mapRoom: { roomKey: '12' } })])).toBe(true);
  });

  it('needs the second call for a note, a failure or an unplaced room', () => {
    expect(resultsAllowEarlyEnd([move], [result({ mapRoom: {}, note: 'different map' })])).toBe(
      false
    );
    expect(resultsAllowEarlyEnd([move], [result({ note: 'No room "12" was found' })])).toBe(false);
    expect(resultsAllowEarlyEnd([move], [result('Error: failed', true)])).toBe(false);
  });
});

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

  it("puts this turn's reference material in front of the player's message", () => {
    const messages = buildGameMasterMessages(history, 'reference', 'I order an ale.');
    expect(messages).toHaveLength(3);
    expect(messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'reference' },
        { type: 'text', text: 'I order an ale.' },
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
    expect(message.content).toEqual([{ type: 'text', text: 'reference' }, ...userContent]);
  });

  it('sends the message alone when there is no reference material', () => {
    expect(buildGameMasterMessages([], '', 'Hello')).toEqual([{ role: 'user', content: 'Hello' }]);
  });
});
