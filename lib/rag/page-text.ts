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

function sameBaseline(a: PageTextItem, b: PageTextItem): boolean {
  return Math.abs(a.y - b.y) <= MAX_BASELINE_DIFF;
}

/** The nearest non-blank item stored before (step -1) or after (step 1) item i. */
function storedNeighbour(items: PageTextItem[], i: number, step: 1 | -1): PageTextItem | null {
  for (let j = i + step; j >= 0 && j < items.length; j += step) {
    if (items[j].str.trim()) return items[j];
  }
  return null;
}

/**
 * A label stored apart from its line: neither item stored next to it is on
 * its baseline. A number stored in sequence with its line (a table cell, a
 * page number in a contents line, a key split into one item per digit) stays
 * where it is.
 */
function storedApart(items: PageTextItem[], i: number): boolean {
  const before = storedNeighbour(items, i, -1);
  const after = storedNeighbour(items, i, 1);
  return !(before && sameBaseline(before, items[i])) && !(after && sameBaseline(after, items[i]));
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
    if (!sameBaseline(item, label)) continue;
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
    if (!isLabel(item) || !storedApart(items, i)) return;
    const target = labelTarget(items, i);
    if (target < 0) return;
    skip.add(i);
    moved.set(target, [...(moved.get(target) ?? []), i]);
  });
  let text = '';
  items.forEach((item, i) => {
    for (const l of moved.get(i) ?? []) text += `${items[l].str.trim()} `;
    if (!skip.has(i)) text += item.str + (item.hasEOL ? '\n' : '');
    // A moved label that ended a line still ends it.
    else if (item.hasEOL && text && !text.endsWith('\n')) text += '\n';
  });
  return text;
}
