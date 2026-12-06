'use client';

// The session's Party panel, which doubles as the marching order: ranks of
// two, front to back (lib/characters/marching-order.ts). Clicking a box opens
// that character's sheet. Rearrange by dragging a box onto another place, or
// with a box's move handle (click, tap, Enter or Space) and then the place to
// move it to; touch screens and keyboards use the handle. Moving onto a
// filled place swaps the two characters. While a box is picked up, an empty
// rank appears at the rear so a character can be moved behind everyone.

import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { GripVertical } from 'lucide-react';
import {
  RANK_SIZE,
  swapPlaces,
  type MarchingOrder,
  type SlotPosition,
} from '@/lib/characters/marching-order';
import { initialsOf } from '@/lib/characters/initials';
import styles from './PartyStatus.module.css';

interface PartyMember {
  id: string;
  characterName: string;
  characterClass: string;
  currentHp: number;
  maxHp: number;
  status: 'active' | 'unconscious' | 'dead';
  /** The character's portrait, shown in the box's circle; initials without one. */
  avatarUrl?: string | null;
}

interface PartyStatusProps {
  members: PartyMember[];
  marchingOrder: MarchingOrder;
  onMarchingOrderChange: (order: MarchingOrder) => void;
  /** The character whose sheet is open, if any. */
  selectedId?: string | null;
  /** Opens (or, for the open one, closes) a character's sheet. */
  onOpenCharacter?: (id: string) => void;
}

const statusDotClass: Record<PartyMember['status'], string> = {
  active: styles.dotActive,
  unconscious: styles.dotUnconscious,
  dead: styles.dotDead,
};

function rankLabel(index: number, count: number): string {
  if (index === 0) return 'Front';
  if (index === count - 1) return 'Rear';
  return String(index + 1);
}

function samePlace(a: SlotPosition | null, b: SlotPosition): boolean {
  return a !== null && a.rank === b.rank && a.place === b.place;
}

export default function PartyStatus({
  members,
  marchingOrder,
  onMarchingOrderChange,
  selectedId = null,
  onOpenCharacter,
}: PartyStatusProps) {
  const [picked, setPicked] = useState<SlotPosition | null>(null);
  const [dropTarget, setDropTarget] = useState<SlotPosition | null>(null);
  const byId = new Map(members.map((m) => [m.id, m]));

  const moveTo = (target: SlotPosition) => {
    if (picked && !samePlace(picked, target)) {
      onMarchingOrderChange(swapPlaces(marchingOrder, picked, target));
    }
    setPicked(null);
    setDropTarget(null);
  };

  // A box: while someone is picked up, the place to move them to; otherwise
  // the character's sheet.
  const handleSelect = (position: SlotPosition, memberId: string | null) => {
    if (picked) moveTo(position);
    else if (memberId) onOpenCharacter?.(memberId);
  };

  // The move handle picks a character up, or puts them back down.
  const handlePick = (position: SlotPosition) => {
    if (samePlace(picked, position)) setPicked(null);
    else if (picked) moveTo(position);
    else setPicked(position);
  };

  // Keys on an empty place (a filled box's buttons handle their own).
  const handleKeyDown = (
    e: KeyboardEvent<HTMLDivElement>,
    position: SlotPosition,
    memberId: string | null
  ) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleSelect(position, memberId);
    } else if (e.key === 'Escape') {
      setPicked(null);
    }
  };

  const dropHandlers = (position: SlotPosition) => ({
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (!samePlace(dropTarget, position)) setDropTarget(position);
    },
    onDragLeave: () => setDropTarget((current) => (samePlace(current, position) ? null : current)),
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      moveTo(position);
    },
  });

  // An extra empty rank at the rear, only while a character is picked up.
  const ranks: MarchingOrder = picked
    ? [...marchingOrder, Array<null>(RANK_SIZE).fill(null)]
    : marchingOrder;

  return (
    <div className={styles.partyStatus}>
      <div className={styles.sectionLabel}>Party</div>
      {members.length === 0 ? (
        <div className={styles.memberList}>
          <p className={styles.empty}>No party members yet.</p>
        </div>
      ) : (
        <>
          <p className={styles.hint}>
            {picked
              ? 'Choose where to move them, or press Escape to cancel.'
              : 'Marching order, front to back. Select a character for their sheet; drag to rearrange.'}
          </p>
          <div className={styles.memberList}>
            {ranks.map((rank, r) => (
              <div key={r} className={styles.rankRow}>
                <span className={styles.rankLabel}>{rankLabel(r, ranks.length)}</span>
                {rank.map((id, p) => {
                  const position = { rank: r, place: p };
                  const member = id ? byId.get(id) : undefined;
                  const classNames = [
                    member ? styles.memberBox : styles.emptyPlace,
                    samePlace(picked, position) ? styles.picked : '',
                    samePlace(dropTarget, position) ? styles.dropTarget : '',
                    member && member.id === selectedId ? styles.selected : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  if (!member) {
                    return (
                      <div
                        key={p}
                        className={classNames}
                        role="button"
                        tabIndex={picked ? 0 : -1}
                        aria-label={`Empty place, ${rankLabel(r, ranks.length)} rank, ${p === 0 ? 'left' : 'right'}. Select to move here.`}
                        onClick={() => handleSelect(position, null)}
                        onKeyDown={(e) => handleKeyDown(e, position, null)}
                        {...dropHandlers(position)}
                      />
                    );
                  }

                  return (
                    // A plain container: the box's two controls (open the sheet,
                    // move handle) are sibling buttons, so neither is hidden
                    // inside the other from assistive technology.
                    <div
                      key={p}
                      className={classNames}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', member.id);
                        setPicked(position);
                      }}
                      onDragEnd={() => {
                        setPicked(null);
                        setDropTarget(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setPicked(null);
                      }}
                      {...dropHandlers(position)}
                    >
                      <button
                        type="button"
                        className={styles.openButton}
                        aria-pressed={member.id === selectedId}
                        aria-label={`${member.characterName}, ${member.characterClass}, ${member.maxHp > 0 ? `${member.currentHp} of ${member.maxHp} HP` : 'HP not set'}, ${rankLabel(r, ranks.length)} rank. ${picked ? 'Select to move here.' : 'Select to open their sheet.'}`}
                        onClick={() => handleSelect(position, member.id)}
                      >
                        <div className={styles.avatarCircle}>
                          {member.avatarUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element -- a user upload from Supabase Storage
                            <img className={styles.avatarImage} src={member.avatarUrl} alt="" />
                          ) : (
                            initialsOf(member.characterName)
                          )}
                        </div>
                        <div className={styles.memberText}>
                          <div className={styles.memberTop}>
                            <span
                              className={`${styles.statusDot} ${statusDotClass[member.status]}`}
                            />
                            <span className={styles.memberName}>{member.characterName}</span>
                          </div>
                          <div className={styles.memberBottom}>
                            <span className={styles.memberClass}>{member.characterClass}</span>
                            <span className={styles.memberHp}>
                              {member.maxHp > 0 ? `${member.currentHp}/${member.maxHp}` : '—/—'}
                            </span>
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        className={styles.moveHandle}
                        aria-pressed={samePlace(picked, position)}
                        aria-label={`Move ${member.characterName} in the marching order`}
                        title="Move in the marching order"
                        onClick={() => handlePick(position)}
                      >
                        <GripVertical size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
