// The character's inventory as Fantasy Grounds' <inventorylist>, shared by
// every system's export. Each item writes name and count, plus weight when
// set (a CoreRPG item field, confirmed in the 5E sample). Item notes have no
// confirmed slot, so they fold into the character's <notes> instead.

import { normalizeInventory } from '../../inventory';
import { idList, leaf } from './xml';

export function inventoryListXml(equipment: unknown[]): string {
  return idList(
    'inventorylist',
    normalizeInventory(equipment).map((item) =>
      [
        leaf('name', 'string', item.name),
        leaf('count', 'number', item.quantity),
        item.weight != null ? leaf('weight', 'number', item.weight) : '',
      ].join('')
    )
  );
}

/** Lines for the character's <notes>: each item's notes, if any have them. */
export function inventoryNoteLines(equipment: unknown[]): string[] {
  const noted = normalizeInventory(equipment).filter((item) => item.notes);
  return noted.length > 0
    ? ['Inventory notes:', ...noted.map((item) => `  - ${item.name}: ${item.notes}`)]
    : [];
}
