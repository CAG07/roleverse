'use client';

// The circular portrait on a character sheet's header. With no portrait it
// shows the character's initials, like the session's Party boxes. When
// editable, the player can add, change or remove the image
// (lib/characters/portrait.ts).

import { useRef, useState } from 'react';
import { initialsOf } from '@/lib/characters/initials';
import { removeCharacterPortrait, setCharacterPortrait } from '@/lib/characters/portrait';
import styles from './CharacterPortrait.module.css';

interface CharacterPortraitProps {
  characterId: string;
  name: string;
  avatarUrl?: string | null;
  /** Called with the new URL (null when removed) once it is saved. */
  onChange?: (url: string | null) => void;
  editable?: boolean;
}

export default function CharacterPortrait({
  characterId,
  name,
  avatarUrl,
  onChange,
  editable = false,
}: CharacterPortraitProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      onChange?.(await action());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    void run(() => setCharacterPortrait(characterId, file, avatarUrl));
  };

  return (
    <div className={styles.portrait}>
      <div className={styles.circle}>
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a user upload from Supabase Storage, not a build-time asset
          <img className={styles.image} src={avatarUrl} alt={`Portrait of ${name}`} />
        ) : (
          <span className={styles.initials} aria-hidden="true">
            {initialsOf(name)}
          </span>
        )}
      </div>
      {editable && (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.action}
            onClick={() => fileInput.current?.click()}
            disabled={busy}
          >
            {busy ? 'Saving…' : avatarUrl ? 'Change' : 'Add portrait'}
          </button>
          {avatarUrl && (
            <button
              type="button"
              className={styles.action}
              onClick={() =>
                void run(async () => (await removeCharacterPortrait(characterId, avatarUrl), null))
              }
              disabled={busy}
            >
              Remove
            </button>
          )}
          <input
            ref={fileInput}
            className={styles.fileInput}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            aria-label={`Choose a portrait for ${name}`}
            onChange={(e) => {
              handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
