'use client';

import styles from './EditCharacterPage.module.css';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { GeneratingIndicator } from '@/components/ui/GeneratingIndicator';
import SystemFields, { buildCharacterColumns, hydrateSystemFieldsValue } from './SystemFields';
import type { SystemFieldsValue } from './SystemFields';
import { editReturnPath, type EditReturn } from '@/lib/characters/edit-return';
import { cleanItem, sameInventory, type InventoryItem } from '@/lib/character/inventory';

/** An inventory row as typed (numbers stay text until saved). */
interface InventoryRow {
  name: string;
  quantity: string;
  weight: string;
  notes: string;
}

const toRow = (item: InventoryItem): InventoryRow => ({
  name: item.name,
  quantity: String(item.quantity),
  weight: item.weight != null ? String(item.weight) : '',
  notes: item.notes ?? '',
});

const emptyRow = (): InventoryRow => ({ name: '', quantity: '1', weight: '', notes: '' });

/** The rows as items; rows with no name are left out. */
function rowsToItems(rows: InventoryRow[]): InventoryItem[] {
  return rows.flatMap((row) => {
    const item = cleanItem({
      name: row.name,
      quantity: parseInt(row.quantity, 10) || 1,
      weight: row.weight.trim() === '' ? undefined : Number(row.weight),
      notes: row.notes,
    });
    return item ? [item] : [];
  });
}

export interface EditCharacterGameData {
  game_data_stats: Record<string, unknown> | null;
  game_data_combat: Record<string, unknown> | null;
  game_data_saves: Record<string, unknown> | null;
  game_data_skills: Record<string, unknown> | null;
}

interface EditCharacterPageProps {
  /** Where saving, cancelling and "back" go: the session when opened from it. */
  returnTo?: EditReturn;
  campaignId: string;
  campaignName: string;
  characterId: string;
  gameSystem: string;
  initialName: string;
  initialRace: string;
  initialClass: string;
  initialLevel: number;
  initialHp: number;
  initialMaxHp: number;
  initialNotes: string;
  initialInventory: InventoryItem[];
  initialGameData: EditCharacterGameData;
}

export function EditCharacterPage({
  returnTo = null,
  campaignId,
  campaignName,
  characterId,
  gameSystem,
  initialName,
  initialRace,
  initialClass,
  initialLevel,
  initialHp,
  initialMaxHp,
  initialNotes,
  initialInventory,
  initialGameData,
}: EditCharacterPageProps) {
  const router = useRouter();
  const backHref = editReturnPath(campaignId, characterId, returnTo);
  const isDcc = gameSystem === 'DCC';
  const minLevel = isDcc ? 0 : 1;
  const [name, setName] = useState(initialName);
  const [race, setRace] = useState(initialRace);
  const [characterClass, setCharacterClass] = useState(initialClass);
  const [level, setLevel] = useState(String(initialLevel));
  const [hp, setHp] = useState(String(initialHp));
  const [maxHp, setMaxHp] = useState(String(initialMaxHp));
  const [notes, setNotes] = useState(initialNotes);
  const [inventory, setInventory] = useState<InventoryRow[]>(() => initialInventory.map(toRow));
  const updateRow = (index: number, patch: Partial<InventoryRow>) =>
    setInventory((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const [systemFields, setSystemFields] = useState<SystemFieldsValue>(() =>
    hydrateSystemFieldsValue(gameSystem, {
      stats: initialGameData.game_data_stats ?? {},
      combat: initialGameData.game_data_combat ?? {},
      saves: initialGameData.game_data_saves ?? {},
      skills: initialGameData.game_data_skills ?? {},
    })
  );
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [fillInHint, setFillInHint] = useState('');
  const [fillingIn, setFillingIn] = useState(false);
  const [fillInError, setFillInError] = useState('');

  const handleFillIn = async () => {
    setFillInError('');
    setFillingIn(true);
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/characters/${characterId}/fill-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hint: fillInHint,
          existing: {
            name,
            race,
            class: characterClass,
            level: parseInt(level, 10) || 0,
            hp: parseInt(hp, 10) || 0,
            maxHp: parseInt(maxHp, 10) || 0,
            notes,
            abilityScores: systemFields.abilityScores,
            fields: systemFields.fields,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFillInError(data.error ?? 'AI fill-in failed.');
        return;
      }
      const character = data.character as {
        name: string;
        race: string;
        class: string;
        level: number;
        hp: number;
        maxHp: number;
        notes: string;
        systemFields: { abilityScores: Record<string, string>; fields: SystemFieldsValue['fields'] };
      };
      setName(character.name);
      setRace(character.race);
      setCharacterClass(character.class);
      setLevel(String(character.level));
      setHp(String(character.hp));
      setMaxHp(String(character.maxHp));
      setNotes(character.notes);
      setSystemFields((prev) => ({
        ...prev,
        abilityScores: character.systemFields.abilityScores,
        fields: character.systemFields.fields,
      }));
    } catch {
      setFillInError('AI fill-in failed. Please try again or fill in the remaining fields manually.');
    } finally {
      setFillingIn(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (!name.trim()) {
      setError('Character name is required.');
      return;
    }

    const parsedLevel = parseInt(level, 10);
    const parsedHp = parseInt(hp, 10);
    const parsedMaxHp = parseInt(maxHp, 10);

    if (isNaN(parsedLevel) || parsedLevel < minLevel) {
      setError(`Level must be ${minLevel} or greater.`);
      return;
    }
    if (isNaN(parsedHp) || parsedHp < 0) {
      setError('HP must be 0 or greater.');
      return;
    }
    if (isNaN(parsedMaxHp) || parsedMaxHp < 0) {
      setError('Max HP must be 0 or greater.');
      return;
    }

    setLoading(true);

    try {
      const supabase = createClient();

      // Fetch the latest raw columns before merging, so an edit made from a form that
      // only knows today's schema keys doesn't clobber keys another concurrent write
      // (another tab, a future feature) added to the same JSONB column.
      const { data: current, error: fetchError } = await supabase
        .from('characters')
        .select('game_data_stats, game_data_combat, game_data_saves, game_data_skills')
        .eq('id', characterId)
        .single();

      if (fetchError) {
        setError(fetchError.message);
        return;
      }

      const built = buildCharacterColumns(gameSystem, systemFields);
      // The inventory is written only when changed here, so an item added on the
      // sheet (in a session, say) while this page was open isn't overwritten.
      const items = rowsToItems(inventory);
      const inventoryChanged = !sameInventory(items, initialInventory);

      const { error: updateError } = await supabase
        .from('characters')
        .update({
          name: name.trim(),
          race: race.trim() || null,
          class: characterClass.trim() || null,
          level: parsedLevel,
          hp: parsedHp,
          max_hp: parsedMaxHp,
          notes: notes.trim() || null,
          ...(inventoryChanged ? { equipment: items } : {}),
          game_data_stats: { ...((current?.game_data_stats as Record<string, unknown>) ?? {}), ...built.stats },
          game_data_combat: {
            ...((current?.game_data_combat as Record<string, unknown>) ?? {}),
            ...built.combat,
          },
          game_data_saves: { ...((current?.game_data_saves as Record<string, unknown>) ?? {}), ...built.saves },
          game_data_skills: {
            ...((current?.game_data_skills as Record<string, unknown>) ?? {}),
            ...built.skills,
          },
        })
        .eq('id', characterId);

      if (updateError) {
        setError(updateError.message);
        return;
      }

      router.push(backHref);
    } catch {
      setError('An unexpected error occurred. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.root}>
      <Link
        href={backHref}
        className={styles.backLink}
      >
        {returnTo === 'session' ? '← Back to Session' : '← Back to Character'}
      </Link>

      <h1 className={styles.pageTitle}>Edit Character</h1>
      <p className={styles.subtitle}>{campaignName}</p>

      <div className={styles.generateCard}>
        <p className={styles.formCardTitle}>AI Fill In Missing Fields</p>
        <div className={styles.formRow}>
          <input
            className={styles.formInput}
            value={fillInHint}
            onChange={(e) => setFillInHint(e.target.value)}
            placeholder="Optional guidance, e.g. focus on backstory and personality"
            disabled={fillingIn}
          />
          <button
            type="button"
            className={styles.btnSubmit}
            onClick={() => void handleFillIn()}
            disabled={fillingIn}
          >
            {fillingIn ? 'Filling In…' : 'Fill In Missing Fields'}
          </button>
        </div>
        <p className={styles.hint}>
          Invents values only for blank fields below — anything already filled in is left exactly
          as-is. Review the results before saving.
        </p>
        {fillingIn && <GeneratingIndicator label="Completing this character — this can take up to 30 seconds." />}
        {fillInError && <p className={styles.errorMsg}>{fillInError}</p>}
      </div>

      <div className={styles.formCard}>
        <p className={styles.formCardTitle}>Character Details</p>
        <form onSubmit={handleSubmit}>
          <div className={styles.formGroup}>
            <label htmlFor="name" className={styles.formLabel}>
              Character Name *
            </label>
            <input
              id="name"
              className={styles.formInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div className={styles.formRow}>
            <div>
              <label htmlFor="race" className={styles.formLabel}>
                Race / Ancestry
              </label>
              <input
                id="race"
                className={styles.formInput}
                value={race}
                onChange={(e) => setRace(e.target.value)}
                placeholder="e.g. Human"
              />
            </div>
            <div>
              <label htmlFor="class" className={styles.formLabel}>
                Class
              </label>
              <input
                id="class"
                className={styles.formInput}
                value={characterClass}
                onChange={(e) => setCharacterClass(e.target.value)}
                placeholder="e.g. Fighter"
              />
            </div>
          </div>

          <div className={styles.formRow}>
            <div>
              <label htmlFor="level" className={styles.formLabel}>
                Level
              </label>
              <input
                id="level"
                type="number"
                min={minLevel}
                max="30"
                className={styles.formInput}
                value={level}
                onChange={(e) => setLevel(e.target.value)}
              />
              {isDcc && (
                <p className={styles.hint}>Level 0 = funnel character.</p>
              )}
            </div>
            <div>
              {/* intentionally empty — cosmetic balance */}
            </div>
          </div>

          <div className={styles.formRow}>
            <div>
              <label htmlFor="hp" className={styles.formLabel}>
                Current HP
              </label>
              <input
                id="hp"
                type="number"
                min="0"
                className={styles.formInput}
                value={hp}
                onChange={(e) => setHp(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="maxHp" className={styles.formLabel}>
                Max HP
              </label>
              <input
                id="maxHp"
                type="number"
                min="0"
                className={styles.formInput}
                value={maxHp}
                onChange={(e) => setMaxHp(e.target.value)}
              />
            </div>
          </div>

          <div className={styles.formGroup}>
            <label htmlFor="notes" className={styles.formLabel}>
              Notes
            </label>
            <textarea
              id="notes"
              className={styles.formTextarea}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Background, personality traits, or other notes…"
            />
          </div>

          <SystemFields gameSystem={gameSystem} value={systemFields} onChange={setSystemFields} />

          <fieldset className={styles.inventory}>
            <legend className={styles.formLabel}>Inventory</legend>
            {inventory.length === 0 ? (
              <p className={styles.inventoryEmpty}>No items yet.</p>
            ) : (
              <div className={styles.inventoryTable}>
                <span className={styles.inventoryHead}>Item</span>
                <span className={styles.inventoryHead}>Quantity</span>
                <span className={styles.inventoryHead}>Weight</span>
                <span className={styles.inventoryHead}>Notes</span>
                <span />
                {inventory.map((row, i) => (
                  <div key={i} className={styles.inventoryRow}>
                    <input
                      className={styles.formInput}
                      value={row.name}
                      onChange={(e) => updateRow(i, { name: e.target.value })}
                      aria-label={`Item ${i + 1} name`}
                      maxLength={200}
                    />
                    <input
                      className={styles.formInput}
                      type="number"
                      min={1}
                      value={row.quantity}
                      onChange={(e) => updateRow(i, { quantity: e.target.value })}
                      aria-label={`Item ${i + 1} quantity`}
                    />
                    <input
                      className={styles.formInput}
                      type="number"
                      min={0}
                      step="any"
                      value={row.weight}
                      onChange={(e) => updateRow(i, { weight: e.target.value })}
                      aria-label={`Item ${i + 1} weight`}
                    />
                    <input
                      className={styles.formInput}
                      value={row.notes}
                      onChange={(e) => updateRow(i, { notes: e.target.value })}
                      aria-label={`Item ${i + 1} notes`}
                      maxLength={500}
                    />
                    <button
                      type="button"
                      className={styles.inventoryRemove}
                      onClick={() => setInventory((rows) => rows.filter((_, j) => j !== i))}
                      aria-label={`Remove item ${i + 1}`}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <button
              type="button"
              className={styles.inventoryAdd}
              onClick={() => setInventory((rows) => [...rows, emptyRow()])}
            >
              + Add item
            </button>
          </fieldset>

          {error && <p className={styles.errorMsg}>{error}</p>}

          <div className={styles.formActions}>
            <button type="submit" disabled={loading} className={styles.btnSubmit}>
              {loading ? 'Saving…' : 'Save Changes'}
            </button>
            <Link
              href={backHref}
              className={styles.btnCancel}
            >
              Cancel
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}
