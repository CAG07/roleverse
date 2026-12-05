// lib/rag/module-file-types.test.ts
import { describe, expect, it } from 'vitest';

import { hasMapsToRead, isImageMapFile, mapNameFromFile } from './module-file-types';

describe('module file types', () => {
  it('reads maps from PDFs and map images only', () => {
    expect(hasMapsToRead('1-module.pdf')).toBe(true);
    expect(hasMapsToRead('1-level4.GIF')).toBe(true);
    expect(hasMapsToRead('1-notes.md')).toBe(false);
    expect(isImageMapFile('1-level4.jpeg')).toBe(true);
  });

  it("names an image map after its file, without the upload prefix or extension", () => {
    expect(mapNameFromFile('1733400000000-Level_4_Tower_Top.png')).toBe('Level 4 Tower Top');
    expect(mapNameFromFile('level4.png')).toBe('level4');
  });
});
