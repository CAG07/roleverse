// lib/rag/pdf-polyfills.test.ts
import { describe, expect, it } from 'vitest';

import './pdf-polyfills';

describe('Math.sumPrecise', () => {
  it('exists and sums precisely', () => {
    const sumPrecise = (Math as unknown as { sumPrecise: (v: Iterable<number>) => number }).sumPrecise;
    expect(typeof sumPrecise).toBe('function');
    expect(sumPrecise([1, 2, 3])).toBe(6);
    expect(sumPrecise([1e20, 1, -1e20])).toBe(1);
    expect(sumPrecise([])).toBe(0);
  });
});
