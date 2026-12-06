'use client';

// The Inventory section of every system's sheet (characters.equipment). Where
// the page lets the player change it (the session and the character's page
// provide InventoryUpdateContext), each item has quantity and Remove buttons
// and an item can be added; elsewhere the list is read-only. The Edit
// Character page has the full editor (weights and notes too).

import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  normalizeInventory,
  addItem,
  setQuantity,
  type InventoryItem,
} from '@/lib/character/inventory';
import { updateCharacterInventory } from '@/lib/characters/character-updates';
import { useInventoryUpdate } from '@/lib/characters/inventory-update-context';
import styles from './InventoryList.module.css';

interface InventoryListProps {
  items: unknown[];
  /** Needed for changes; without it the list is read-only. */
  characterId?: string;
}

/** Where an item shown on the sheet is in the list as just read (it may have moved). */
function indexOf(items: InventoryItem[], item: InventoryItem, shownAt: number): number {
  const same = (x: InventoryItem) => JSON.stringify(x) === JSON.stringify(item);
  if (items[shownAt] && same(items[shownAt])) return shownAt;
  return items.findIndex(same);
}

export default function InventoryList({ items, characterId }: InventoryListProps) {
  const onChange = useInventoryUpdate();
  const editable = !!characterId && !!onChange;
  // The list as last saved here, until the page passes the saved list back.
  const [saved, setSaved] = useState<{ from: unknown[]; items: InventoryItem[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [quantity, setQuantityText] = useState('1');

  const shown = saved && saved.from === items ? saved.items : normalizeInventory(items);

  const save = async (edit: (list: InventoryItem[]) => InventoryItem[]) => {
    if (!characterId || !onChange) return;
    setBusy(true);
    setError('');
    try {
      const next = await updateCharacterInventory(characterId, edit);
      setSaved({ from: items, items: next });
      onChange(characterId, next);
      return true;
    } catch {
      setError('Could not save the inventory. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const changeQuantity = (item: InventoryItem, at: number, by: number) =>
    void save((list) => {
      const i = indexOf(list, item, at);
      return i < 0 ? list : setQuantity(list, i, list[i].quantity + by);
    });

  const remove = (item: InventoryItem, at: number) =>
    void save((list) => {
      const i = indexOf(list, item, at);
      return i < 0 ? list : setQuantity(list, i, 0);
    });

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await save((list) => addItem(list, { name, quantity: parseInt(quantity, 10) || 1 }));
    if (ok) {
      setName('');
      setQuantityText('1');
    }
  };

  return (
    <div>
      <div className={styles.sectionLabel}>Inventory</div>
      {shown.length === 0 ? (
        <p className={styles.empty}>No items yet.</p>
      ) : (
        <ul className={styles.list}>
          {shown.map((item, i) => (
            <li key={`${i}-${item.name}`} className={styles.row}>
              <span className={styles.name}>{item.name}</span>
              {editable ? (
                <span className={styles.controls}>
                  <button
                    type="button"
                    className={styles.stepBtn}
                    disabled={busy}
                    onClick={() => changeQuantity(item, i, -1)}
                    aria-label={`One fewer ${item.name}`}
                  >
                    −
                  </button>
                  <span className={styles.badge}>×{item.quantity}</span>
                  <button
                    type="button"
                    className={styles.stepBtn}
                    disabled={busy}
                    onClick={() => changeQuantity(item, i, 1)}
                    aria-label={`One more ${item.name}`}
                  >
                    +
                  </button>
                </span>
              ) : (
                <span className={styles.badge}>×{item.quantity}</span>
              )}
              {item.weight != null && <span className={styles.badge}>{item.weight} lb</span>}
              {editable && (
                <button
                  type="button"
                  className={styles.removeBtn}
                  disabled={busy}
                  onClick={() => remove(item, i)}
                  aria-label={`Remove ${item.name}`}
                >
                  Remove
                </button>
              )}
              {item.notes && <span className={styles.detail}>{item.notes}</span>}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form className={styles.addRow} onSubmit={(e) => void add(e)}>
          <input
            className={styles.nameInput}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Add an item"
            aria-label="New item name"
            maxLength={200}
          />
          <input
            className={styles.qtyInput}
            type="number"
            min={1}
            value={quantity}
            onChange={(e) => setQuantityText(e.target.value)}
            aria-label="New item quantity"
          />
          <button type="submit" className={styles.addBtn} disabled={busy || !name.trim()}>
            Add
          </button>
        </form>
      )}
      {error && <p className={styles.error}>{error}</p>}
    </div>
  );
}
