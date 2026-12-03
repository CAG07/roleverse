'use client';

import { useState, type MouseEvent } from 'react';
import { X, Maximize2, Image as ImageIcon } from 'lucide-react';
import type { SceneMedia } from '@/lib/types/session';
import ScenePickerModal from './ScenePickerModal';
import styles from './SceneDisplay.module.css';

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

function getYoutubeEmbedUrl(videoId?: string): string | null {
  if (!videoId || !YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) return null;
  return `https://www.youtube.com/embed/${videoId}`;
}

interface SceneDisplayProps {
  media: SceneMedia | null;
  onClose?: () => void;
  /** Called when the player picks an asset from the scene library to attach. */
  onAttach?: (media: SceneMedia) => void;
  campaignId?: string;
  /** Render a slim single-row placeholder instead of the full empty state (used
   * when the scene panel has collapsed because there's no media to show). */
  compact?: boolean;
}

export default function SceneDisplay({
  media,
  onClose,
  onAttach,
  campaignId,
  compact = false,
}: SceneDisplayProps) {
  const [expanded, setExpanded] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const youtubeEmbedUrl = media?.type === 'youtube' ? getYoutubeEmbedUrl(media.videoId) : null;

  if (!media) {
    if (compact) {
      return (
        <div className={styles.sceneEmptyCompact}>
          <ImageIcon size={14} className={styles.emptyIcon} />
          <span className={styles.emptyLabel}>Scene Display</span>
        </div>
      );
    }
    return (
      <div className={styles.sceneEmpty}>
        <span className={`${styles.corner} ${styles.tl}`} />
        <span className={`${styles.corner} ${styles.tr}`} />
        <span className={`${styles.corner} ${styles.bl}`} />
        <span className={`${styles.corner} ${styles.br}`} />
        <ImageIcon size={32} className={styles.emptyIcon} />
        <span className={styles.emptyLabel}>Scene Display</span>
        <span className={styles.emptySub}>Campaign art and photos will appear here</span>
        {onAttach && campaignId && (
          <>
            <button
              type="button"
              className={styles.attachBtn}
              onClick={() => setPickerOpen(true)}
            >
              + Attach Scene
            </button>
            <ScenePickerModal
              open={pickerOpen}
              campaignId={campaignId}
              onClose={() => setPickerOpen(false)}
              onSelect={onAttach}
            />
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <div className={styles.scenePanel}>
        <span className={`${styles.corner} ${styles.tl}`} />
        <span className={`${styles.corner} ${styles.tr}`} />
        <span className={`${styles.corner} ${styles.bl}`} />
        <span className={`${styles.corner} ${styles.br}`} />

        <div className={styles.mediaContainer}>
          {youtubeEmbedUrl ? (
            <iframe
              src={youtubeEmbedUrl}
              title={media.caption ?? 'Scene video'}
              className={styles.sceneFrame}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          ) : media.type === 'image' && media.url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media.url} alt={media.caption ?? 'Scene image'} className={styles.sceneImg} />
          ) : null}
          {/* A player's own uploaded image needs no label; only scenes the
              app picked for them say where they came from. */}
          {media.source !== 'campaign_asset' && (
            <span className={styles.sourceLabel}>
              {media.source === 'ai_generated' ? 'AI Generated' : 'From Module'}
            </span>
          )}
          <div className={styles.controls}>
            {onAttach && campaignId && (
              <button
                className={styles.ctrlBtn}
                onClick={() => setPickerOpen(true)}
                aria-label="Change scene"
                type="button"
              >
                <ImageIcon size={14} />
              </button>
            )}
            <button
              className={styles.ctrlBtn}
              onClick={() => setExpanded(true)}
              aria-label="Expand"
              type="button"
            >
              <Maximize2 size={14} />
            </button>
            <button
              className={`${styles.ctrlBtn} ${styles.close}`}
              onClick={onClose}
              aria-label="Close scene"
              type="button"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {media.caption && (
          <div className={styles.caption}>
            <ImageIcon
              size={12}
              color="var(--gold-dim)"
              style={{ marginTop: '2px', flexShrink: 0 }}
            />
            <p className={styles.captionText}>{media.caption}</p>
          </div>
        )}
      </div>

      {expanded && (
        <div className={styles.lightbox} onClick={() => setExpanded(false)}>
          <div
            className={styles.lightboxInner}
            onClick={(e: MouseEvent<HTMLDivElement>) => e.stopPropagation()}
          >
            <button
              className={styles.lightboxClose}
              onClick={() => setExpanded(false)}
              aria-label="Close fullscreen"
              type="button"
            >
              <X size={14} />
            </button>
            {youtubeEmbedUrl ? (
              <iframe
                src={youtubeEmbedUrl}
                title={media.caption ?? 'Scene video'}
                className={styles.lightboxFrame}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            ) : media.type === 'image' && media.url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={media.url}
                alt={media.caption ?? 'Scene image'}
                className={styles.lightboxImg}
              />
            ) : null}
            {media.caption && <p className={styles.lightboxCaption}>{media.caption}</p>}
          </div>
        </div>
      )}

      {onAttach && campaignId && (
        <ScenePickerModal
          open={pickerOpen}
          campaignId={campaignId}
          onClose={() => setPickerOpen(false)}
          onSelect={onAttach}
        />
      )}
    </>
  );
}
