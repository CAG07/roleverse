// lib/rag/page-text.ts
// A PDF page's text, in the PDF's own order (as unpdf's extractText joins it)
// except for room labels printed in a margin. Many modules print a room's
// number beside its first line ("7." at the left of "This room contains..."),
// and some PDFs store those labels apart from the text they belong to, so a
// plain read can put "7." before Room 6's text ("7. 6. Many dusty..."). That
// runs one room's entry into the next and swaps their text. Here each such
// label is moved to just before the text on its own line.

/** One text item of a page (pdf.js getTextContent), with its position. */
export interface PageTextItem {
  str: string;
  /** Left edge and baseline, in PDF units (y grows upward). */
  x: number;
  y: number;
  width: number;
  hasEOL?: boolean;
}

/** A room label on its own: "7", "7.", "12a.", "1-2", "A3", "EL7". */
const LABEL = /^\s*(?:[A-Z]{1,3})?\d+[A-Za-z]?(?:[-.]\d+)*[.:)]?\s*$/;
/** How close a line's text must start after a label, and how level with it, in PDF units. */
const MAX_GAP = 80;
const MAX_BASELINE_DIFF = 2;

function isLabel(item: PageTextItem): boolean {
  return item.str.length <= 8 && LABEL.test(item.str);
}

/**
 * The item a label belongs before: the nearest text to its right on the same
 * baseline, within MAX_GAP. -1 when there is none, or when it already follows
 * the label (nothing but blank items between).
 */
function labelTarget(items: PageTextItem[], i: number): number {
  const label = items[i];
  const right = label.x + label.width;
  let best = -1;
  for (let j = 0; j < items.length; j++) {
    const item = items[j];
    if (j === i || !item.str.trim() || isLabel(item)) continue;
    if (Math.abs(item.y - label.y) > MAX_BASELINE_DIFF) continue;
    const gap = item.x - right;
    if (gap < -1 || gap > MAX_GAP) continue;
    if (best < 0 || item.x < items[best].x) best = j;
  }
  if (best < 0) return -1;
  const between = best > i ? items.slice(i + 1, best) : null;
  return between && between.every((item) => !item.str.trim()) ? -1 : best;
}

/** The page's text, with margin room labels moved in front of their line. */
export function pageTextWithLabelsInPlace(items: PageTextItem[]): string {
  const moved = new Map<number, number[]>(); // target index -> labels to put before it
  const skip = new Set<number>();
  items.forEach((item, i) => {
    if (!isLabel(item)) return;
    const target = labelTarget(items, i);
    if (target < 0) return;
    skip.add(i);
    moved.set(target, [...(moved.get(target) ?? []), i]);
  });
  let text = '';
  items.forEach((item, i) => {
    for (const l of moved.get(i) ?? []) text += `${items[l].str.trim()} `;
    if (!skip.has(i)) text += item.str + (item.hasEOL ? '\n' : '');
  });
  return text;
}
