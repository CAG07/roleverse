// lib/rag/pdf-polyfills.ts
// The PDF engine (pdf.js, inside unpdf) calls Math.sumPrecise, a newer
// JavaScript addition that the server's Node version doesn't have yet. pdf.js
// catches the error and logs "Math.sumPrecise is not a function" for every
// page it measures, and falls back. This adds the function where it's missing,
// so the log stays quiet. Import it before unpdf.

interface MathWithSumPrecise extends Math {
  sumPrecise?: (values: Iterable<number>) => number;
}

const math = Math as MathWithSumPrecise;

if (typeof math.sumPrecise !== 'function') {
  // Kahan–Neumaier summation: close to the exact sum, as the real function intends.
  math.sumPrecise = (values: Iterable<number>): number => {
    let sum = 0;
    let compensation = 0;
    for (const value of values) {
      const next = sum + value;
      compensation += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
      sum = next;
    }
    return sum + compensation;
  };
}

export {};
