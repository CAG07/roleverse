// lib/sessions/agent-label.test.ts
import { describe, expect, it } from 'vitest';

import { createLabelStripper, stripAgentLabel } from './agent-label';

function streamed(pieces: string[]): string {
  const stripper = createLabelStripper();
  return pieces.map((p) => stripper.push(p)).join('') + stripper.flush();
}

describe('agent label stripping', () => {
  it('removes a leading agent label from a whole reply', () => {
    expect(stripAgentLabel('[Game Master] Let me give you a fuller picture.')).toBe('Let me give you a fuller picture.');
    expect(stripAgentLabel('  [Lore Keeper]\n\nThe smith was Aldric.')).toBe('The smith was Aldric.');
  });

  it('removes a label split across streamed pieces', () => {
    expect(streamed(['[Ga', 'me Mas', 'ter]', ' ', 'Room 14 ', 'is a cave.'])).toBe('Room 14 is a cave.');
  });

  it('leaves replies without a label unchanged, holding back nothing once it is clear', () => {
    const stripper = createLabelStripper();
    expect(stripper.push('The cave')).toBe('The cave');
    expect(stripper.push(' is quiet.')).toBe(' is quiet.');
    expect(stripper.flush()).toBe('');
  });

  it('keeps a bracket that only looks like the start of a label', () => {
    expect(streamed(['[', 'Roll a d20]', ' to search.'])).toBe('[Roll a d20] to search.');
    expect(stripAgentLabel('Later the [Game Master] label appears.')).toBe('Later the [Game Master] label appears.');
  });

  it('returns a short reply held back at the end', () => {
    expect(streamed(['[Ga'])).toBe('[Ga');
  });

  it('removes bold, lowercase and colon variants', () => {
    expect(stripAgentLabel('[Game Master]: The cave is quiet.')).toBe('The cave is quiet.');
    expect(stripAgentLabel('**[Game Master]** The cave is quiet.')).toBe('The cave is quiet.');
    expect(stripAgentLabel('[game master] The cave is quiet.')).toBe('The cave is quiet.');
    expect(streamed(['**[Lore', ' Keeper]**', ':', ' Aldric was the smith.'])).toBe('Aldric was the smith.');
    expect(streamed(['[Game Master]', ':', ' ', 'Done.'])).toBe('Done.');
  });

  it('keeps bold text that is not a label', () => {
    expect(streamed(['**', 'Room 14**', ' is quiet.'])).toBe('**Room 14** is quiet.');
  });
});
