'use client';

import Link from 'next/link';
import { X } from 'lucide-react';
import CharacterSheet from './CharacterSheet';
import CharacterHeaderBanner from './CharacterHeaderBanner';
import styles from './CharacterSheetModal.module.css';

interface DCCFunnelMember {
  id: string;
  name: string;
  occupation?: string;
  hp?: { current: number; max: number };
  ac?: number;
}

interface CharacterSheetModalProps {
  open: boolean;
  onClose: () => void;
  characterId: string;
  gameSystem: string;
  characterData: Record<string, unknown>;
  equipment?: unknown[];
  rawGameDataStats?: Record<string, unknown>;
  funnelParty?: DCCFunnelMember[];
  /** The character's portrait, shown and editable in the header (as on the campaign's character page). */
  avatarUrl?: string | null;
  onAvatarChange?: (url: string | null) => void;
  /** Where "Edit sheet" goes (the campaign's character edit page). */
  editHref?: string;
}

export default function CharacterSheetModal({
  open,
  onClose,
  characterId,
  gameSystem,
  characterData,
  equipment,
  rawGameDataStats,
  funnelParty,
  avatarUrl,
  onAvatarChange,
  editHref,
}: CharacterSheetModalProps) {
  if (!open) return null;

  const metaParts = [
    characterData.race as string | undefined,
    characterData.class as string | undefined,
    characterData.level != null ? `Level ${characterData.level}` : null,
  ];

  return (
    <div className={styles.overlay} role="presentation" onClick={onClose}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Full character sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <span className={`${styles.corner} ${styles.tl}`} />
        <span className={`${styles.corner} ${styles.tr}`} />
        <span className={`${styles.corner} ${styles.bl}`} />
        <span className={`${styles.corner} ${styles.br}`} />

        <button
          type="button"
          className={styles.closeBtn}
          onClick={onClose}
          aria-label="Close full character sheet"
        >
          <X size={16} />
        </button>

        <div className={styles.scrollArea}>
          {editHref && (
            <div className={styles.toolbar}>
              <Link href={editHref} className={styles.editLink}>
                Edit sheet
              </Link>
            </div>
          )}
          <CharacterHeaderBanner
            name={(characterData.name as string) ?? 'Unknown'}
            gameSystem={gameSystem}
            metaParts={metaParts}
            hp={characterData.hp as number | undefined}
            maxHp={characterData.maxHp as number | undefined}
            portrait={{ characterId, avatarUrl, onChange: onAvatarChange, editable: true }}
          />
          <CharacterSheet
            characterId={characterId}
            gameSystem={gameSystem}
            characterData={characterData}
            equipment={equipment}
            rawGameDataStats={rawGameDataStats}
            funnelParty={funnelParty}
          />
        </div>
      </div>
    </div>
  );
}
