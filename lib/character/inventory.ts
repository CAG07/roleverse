// lib/character/inventory.ts
// A character's inventory (characters.equipment, a JSONB list), the same for
// every game system. Older rows hold items in several shapes (a plain string,
// or an object naming its fields name/item/title, quantity/qty/count, ...);
// normalizeInventory reads them all, and every edit writes the one shape below.

export interface InventoryItem {
  name: string;
  /** A whole number, at least 1. */
  quantity: number;
  /** Weight per the sheet's own unit; 0 or more. */
  weight?: number;
  notes?: string;
}

function asWhole(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : undefined;
}

function asWeight(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** One item in the stored shape, or null when it has no name. */
export function cleanItem(item: {
  name: string;
  quantity?: number;
  weight?: number;
  notes?: string;
}): InventoryItem | null {
  const name = item.name.trim();
  if (!name) return null;
  const quantity = Math.max(1, asWhole(item.quantity) ?? 1);
  const weight = asWeight(item.weight);
  const notes = asText(item.notes);
  return {
    name,
    quantity,
    ...(weight !== undefined ? { weight } : {}),
    ...(notes ? { notes } : {}),
  };
}

function readItem(raw: unknown): InventoryItem | null {
  if (typeof raw === 'string') return cleanItem({ name: raw });
  if (!raw || typeof raw !== 'object') return raw == null ? null : cleanItem({ name: String(raw) });
  const r = raw as Record<string, unknown>;
  return cleanItem({
    name: asText(r.name) ?? asText(r.item) ?? asText(r.title) ?? 'Unknown item',
    quantity: asWhole(r.quantity) ?? asWhole(r.qty) ?? asWhole(r.count),
    weight: asWeight(r.weight) ?? asWeight(r.lbs),
    notes: asText(r.notes) ?? asText(r.description) ?? asText(r.properties) ?? asText(r.type),
  });
}

/** The stored inventory, whatever shape each item was saved in. */
export function normalizeInventory(raw: unknown): InventoryItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(readItem).filter((item): item is InventoryItem => item !== null);
}

export function addItem(
  items: InventoryItem[],
  item: Parameters<typeof cleanItem>[0]
): InventoryItem[] {
  const clean = cleanItem(item);
  return clean ? [...items, clean] : items;
}

export function removeItem(items: InventoryItem[], index: number): InventoryItem[] {
  return items.filter((_, i) => i !== index);
}

/** Sets an item's quantity; below 1 removes it. */
export function setQuantity(
  items: InventoryItem[],
  index: number,
  quantity: number
): InventoryItem[] {
  if (index < 0 || index >= items.length) return items;
  if (quantity < 1) return removeItem(items, index);
  return items.map((item, i) => (i === index ? { ...item, quantity: Math.floor(quantity) } : item));
}

/** Two lists hold the same items, in the same order. */
export function sameInventory(a: InventoryItem[], b: InventoryItem[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
