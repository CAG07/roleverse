'use client';
import { createContext, useContext } from 'react';
import type { InventoryItem } from '@/lib/character/inventory';

/** Provided by a page that lets the player change a character's inventory on
 *  the sheet (the session, the character's page): told each saved list so it
 *  can update its own copy of the character. Undefined means the sheet's
 *  inventory is read-only there. */
export type InventoryUpdateCallback = (characterId: string, items: InventoryItem[]) => void;

export const InventoryUpdateContext = createContext<InventoryUpdateCallback | undefined>(undefined);

export function useInventoryUpdate(): InventoryUpdateCallback | undefined {
  return useContext(InventoryUpdateContext);
}
