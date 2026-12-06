// lib/character/inventory.test.ts
import { describe, expect, it } from 'vitest';
import {
  addItem,
  cleanItem,
  normalizeInventory,
  removeItem,
  sameInventory,
  setQuantity,
} from './inventory';
import { inventoryListXml, inventoryNoteLines } from './export/fantasy-grounds/inventory';
import { exportDnd5e } from './export/fantasy-grounds/dnd5e';
import { exportAdd } from './export/fantasy-grounds/add';
import { buildPlainTextSheet } from './export/plain-text';
import { parsePlainTextCharacterSheet } from './import/plain-text';
import type { AssembledCharacterData } from '@/lib/types/character';

describe('normalizeInventory', () => {
  it('reads every shape items were stored in', () => {
    expect(
      normalizeInventory([
        'Rope',
        { name: 'Torch', quantity: 6, weight: 1 },
        { item: 'Rations', qty: '7', lbs: 2, description: 'Iron rations' },
        { title: 'Arrows', count: 20 },
        { name: '  ' },
        null,
      ])
    ).toEqual([
      { name: 'Rope', quantity: 1 },
      { name: 'Torch', quantity: 6, weight: 1 },
      { name: 'Rations', quantity: 7, weight: 2, notes: 'Iron rations' },
      { name: 'Arrows', quantity: 20 },
      { name: 'Unknown item', quantity: 1 },
    ]);
    expect(normalizeInventory(null)).toEqual([]);
    expect(normalizeInventory({})).toEqual([]);
  });

  it('cleans what is typed: a name, a whole quantity of at least 1, a weight of 0 or more', () => {
    expect(cleanItem({ name: ' Lantern ', quantity: 0, weight: -2, notes: ' ' })).toEqual({
      name: 'Lantern',
      quantity: 1,
    });
    expect(cleanItem({ name: '', quantity: 3 })).toBeNull();
    expect(cleanItem({ name: 'Oil', quantity: 2.7, weight: 0 })).toEqual({
      name: 'Oil',
      quantity: 2,
      weight: 0,
    });
  });
});

describe('inventory edits', () => {
  const items = normalizeInventory(['Rope', { name: 'Torch', quantity: 2 }]);

  it('adds, removes and changes quantities', () => {
    expect(addItem(items, { name: 'Oil', quantity: 3 })).toHaveLength(3);
    expect(addItem(items, { name: ' ' })).toBe(items);
    expect(removeItem(items, 0)).toEqual([{ name: 'Torch', quantity: 2 }]);
    expect(setQuantity(items, 1, 5)[1].quantity).toBe(5);
    expect(setQuantity(items, 1, 0)).toEqual([{ name: 'Rope', quantity: 1 }]);
    expect(setQuantity(items, 9, 5)).toBe(items);
  });

  it('compares lists', () => {
    expect(sameInventory(items, normalizeInventory(['Rope', { name: 'Torch', quantity: 2 }]))).toBe(
      true
    );
    expect(sameInventory(items, removeItem(items, 0))).toBe(false);
  });
});

describe('Fantasy Grounds inventory', () => {
  const equipment = [
    { name: 'Rope', quantity: 1, weight: 10, notes: '50 ft' },
    { name: 'Torch', quantity: 6 },
  ];
  const data = { name: 'Test', features: [] } as unknown as AssembledCharacterData;

  it('writes name, count and weight, and folds item notes into the notes', () => {
    const xml = inventoryListXml(equipment);
    expect(xml).toContain('<name type="string">Rope</name>');
    expect(xml).toContain('<count type="number">6</count>');
    expect(xml).toContain('<weight type="number">10</weight>');
    expect(xml.match(/<weight /g)).toHaveLength(1);
    expect(inventoryNoteLines(equipment)).toEqual(['Inventory notes:', '  - Rope: 50 ft']);
    expect(inventoryNoteLines([{ name: 'Torch' }])).toEqual([]);
  });

  it('is in the 5E and AD&D exports', () => {
    for (const out of [exportDnd5e(data, equipment), exportAdd('ADD2E', data, equipment)]) {
      expect(out).toContain('<inventorylist>');
      expect(out).toContain('<name type="string">Torch</name>');
      expect(out).toContain('Rope: 50 ft');
    }
  });
});

describe('plain-text inventory', () => {
  it('round-trips names and quantities', () => {
    const data = { name: 'Test', features: [] } as unknown as AssembledCharacterData;
    const text = buildPlainTextSheet('ADD2E', data, ['Rope', { name: 'Torch', quantity: 6 }]);
    expect(text).toContain('  - Torch x6');
    const parsed = parsePlainTextCharacterSheet('ADD2E', text!);
    expect('error' in parsed).toBe(false);
    if ('error' in parsed) return;
    expect(normalizeInventory(parsed.equipment)).toEqual([
      { name: 'Rope', quantity: 1 },
      { name: 'Torch', quantity: 6 },
    ]);
  });
});
