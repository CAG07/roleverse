// lib/rag/pdf-pages.test.ts
import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';

import { imageDimensions, renderImageMap } from './pdf-pages';

describe('imageDimensions', () => {
  it('reads PNG, JPEG and GIF sizes from the header without decoding', () => {
    const canvas = createCanvas(123, 45);
    expect(imageDimensions(canvas.toBuffer('image/png'))).toEqual({ width: 123, height: 45 });
    expect(imageDimensions(canvas.toBuffer('image/jpeg'))).toEqual({ width: 123, height: 45 });
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    expect(imageDimensions(gif)).toEqual({ width: 1, height: 1 });
  });

  it('returns null for something that is not an image', () => {
    expect(imageDimensions(Buffer.from('%PDF-1.7 not an image'))).toBeNull();
  });
});

describe('renderImageMap', () => {
  it('refuses an image too large to decode safely, before decoding it', async () => {
    // A PNG header claiming 20000×20000 pixels; the rest of the file is never read.
    const header = createCanvas(1, 1).toBuffer('image/png');
    header.writeUInt32BE(20000, 16);
    header.writeUInt32BE(20000, 20);
    await expect(renderImageMap(header)).rejects.toThrow('too large to read');
  });
});
