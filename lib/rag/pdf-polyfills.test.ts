// lib/rag/pdf-polyfills.test.ts
import { describe, expect, it } from 'vitest';

import './pdf-polyfills';

describe('Math.sumPrecise', () => {
  it('exists and sums precisely', () => {
    const sumPrecise = (Math as unknown as { sumPrecise: (v: Iterable<number>) => number }).sumPrecise;
    expect(typeof sumPrecise).toBe('function');
    expect(sumPrecise([1, 2, 3])).toBe(6);
    expect(sumPrecise([1e20, 1, -1e20])).toBe(1);
    expect(Object.is(sumPrecise([]), -0)).toBe(true);
  });

  it('keeps infinities and overflow as the real function does', () => {
    const sumPrecise = (Math as unknown as { sumPrecise: (v: Iterable<number>) => number }).sumPrecise;
    expect(sumPrecise([Infinity, 1])).toBe(Infinity);
    expect(sumPrecise([1e308, 1e308])).toBe(Infinity);
    expect(sumPrecise([Infinity, -Infinity])).toBeNaN();
    expect(() => sumPrecise(['1' as unknown as number])).toThrow(TypeError);
  });
});
