// lib/rag/chunk.test.ts
import { describe, expect, it } from 'vitest';

import { chunkText } from './chunk';

// A module page often comes out of a PDF as one long paragraph of single lines.
const longParagraph = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} describes the room.`).join(' ');

describe('chunkText', () => {
  it('keeps short text whole', () => {
    expect(chunkText('One short paragraph.')).toEqual(['One short paragraph.']);
  });

  it('with overlapLongParagraphs, overlaps chunks split inside one long paragraph', () => {
    const chunks = chunkText(longParagraph, { overlapLongParagraphs: true });
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].startsWith(chunks[i - 1].slice(-200))).toBe(true);
      expect(chunks[i].length).toBeLessThanOrEqual(1200);
    }
  });

  it('by default, splits a long paragraph without the overlap, as baseline ingestion always has', () => {
    const chunks = chunkText(longParagraph);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[1].startsWith(chunks[0].slice(-200))).toBe(false);
  });

  it('loses no text either way', () => {
    for (const options of [{}, { overlapLongParagraphs: true }]) {
      const joined = chunkText(longParagraph, options).join(' ');
      for (let i = 0; i < 60; i++) expect(joined).toContain(`Sentence number ${i} describes`);
    }
  });
});
