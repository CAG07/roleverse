'use client';

import {
  useState,
  useRef,
  useEffect,
  useCallback,
  type ChangeEvent,
  type KeyboardEvent,
  type UIEvent,
} from 'react';
import { Send, Mic, Keyboard, Image as ImageIcon, ChevronDown } from 'lucide-react';
import D20Icon from '@/components/icons/D20Icon';
import styles from './ChatWindow.module.css';
import type { ChatMessage, SceneMedia, AgentType, TranscriptEntry, FlaggedHpChange } from '@/lib/types/session';
import type { AgentMessage, AgentSceneMedia } from '@/lib/mcp/types';
import type { FlaggedNpc } from '@/lib/types/npc';
import { updateCharacterHp } from '@/lib/characters/character-updates';
import { useHpUpdate } from '@/lib/characters/hp-update-context';
import { transcriptToMessages } from '@/lib/sessions/transcript-to-messages';
import { MAX_MESSAGE_LENGTH } from '@/lib/sessions/rate-limit';
import { MAX_HISTORY_MESSAGES } from '@/lib/sessions/history';

/** Kept in sync with ChatWindow.module.css's `.inputTextarea` max-height (~2in cap). */
const MAX_TEXTAREA_HEIGHT_PX = 192;

// Agent color/label mapping — matches design spec
const AGENT_CONFIG: Record<string, { accent: string; label: string }> = {
  game_master: { accent: '#2c5d8f', label: 'Game Master' },
  rules_arbiter: { accent: '#4f6070', label: 'Rules Arbiter' },
  lore_keeper: { accent: '#6a3a8a', label: 'Lore Keeper' },
};
const DEFAULT_AGENT = AGENT_CONFIG.game_master;

function getAgentConfig(agentType: string | undefined): { accent: string; label: string } {
  return (agentType ? AGENT_CONFIG[agentType] : null) ?? DEFAULT_AGENT;
}

// Simple markdown: **bold**, *italic*, and the 🎲 dice-roll marker. Used for agent
// bubbles, streaming messages, and player bubbles alike — the swap only ever fires
// in practice on agent-authored text (roll-dice tool output uses 🎲 as a stable
// anchor that agents tend to carry into their narration verbatim), since a player
// would have to type the literal emoji themselves for it to apply to their bubble.
function renderMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|🎲)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    if (part === '🎲') {
      return <D20Icon key={i} className={styles.inlineDiceIcon} ariaLabel="Dice roll" />;
    }
    return part.split('\n').map((line, j, arr) => (
      <span key={`${i}-${j}`}>
        {line}
        {j < arr.length - 1 && <br />}
      </span>
    ));
  });
}

function relativeTime(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return date.toLocaleDateString();
}

function parseSSEEvent(raw: string): { event: string; data: unknown } | null {
  const lines = raw.split('\n');
  let event = 'message';
  let dataStr = '';

  for (const line of lines) {
    if (line.startsWith('event: ')) {
      event = line.slice(7);
    } else if (line.startsWith('data: ')) {
      dataStr += line.slice(6);
    }
  }

  if (!dataStr) return null;

  try {
    return { event, data: JSON.parse(dataStr) as unknown };
  } catch {
    return { event, data: dataStr };
  }
}

type FlaggedHpChangeWithKey = FlaggedHpChange & { key: string };

interface StreamingMsg {
  id: string;
  agentType: AgentType;
  content: string;
  flaggedNpcs?: FlaggedNpc[];
  flaggedHpChanges?: FlaggedHpChangeWithKey[];
}

/** How close to the bottom (px) counts as "at bottom" for auto-scroll / button visibility */
const NEAR_BOTTOM_THRESHOLD = 150;

interface ChatWindowProps {
  onSceneMediaUpdate?: (media: SceneMedia) => void;
  /** Called after each reply finishes (or fails), e.g. to refresh the party's map location. */
  onReplyComplete?: () => void;
  sessionId: string;
  campaignId: string;
  initialTranscript?: TranscriptEntry[];
}

export default function ChatWindow({
  onSceneMediaUpdate,
  onReplyComplete,
  sessionId,
  campaignId,
  initialTranscript = [],
}: ChatWindowProps) {
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    transcriptToMessages(initialTranscript)
  );
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [streamingMessage, setStreamingMessage] = useState<StreamingMsg | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  /** NPC names already added or dismissed this session — suppresses repeat prompts. */
  const resolvedNpcNamesRef = useRef<Set<string>>(new Set());
  const [npcActionState, setNpcActionState] = useState<Record<string, 'adding' | 'resolved' | 'error'>>({});
  const [hpChangeActionState, setHpChangeActionState] = useState<Record<string, 'applying' | 'resolved' | 'error'>>({});

  const onHpChange = useHpUpdate();

  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef(messages);
  const streamingMsgRef = useRef<StreamingMsg | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const tokenRafRef = useRef<number | null>(null);
  /**
   * Whether the feed should follow new content. Decided by the player's own
   * scrolling (and set again on every send), never by measuring after new
   * content has landed: a long reply, or a burst of streamed text, can add more
   * than NEAR_BOTTOM_THRESHOLD in one render and would otherwise stop the
   * follow mid-reply.
   */
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Follow new messages and streamed text while stuck to the bottom; otherwise
  // offer the jump-to-latest button.
  const streamingContent = streamingMessage?.content;

  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowScrollButton(false);
    } else {
      setShowScrollButton(true);
    }
  }, [messages, streamingContent, isLoading]);

  // Only the player's scrolling changes whether the feed follows. Content
  // growing below doesn't fire scroll events, and the programmatic scroll above
  // lands at the bottom, so it keeps the follow on.
  const handleFeedScroll = useCallback((_e: UIEvent<HTMLDivElement>) => {
    const el = feedRef.current;
    if (!el) return;
    // The follow flag is set right away, not on the next frame: streamed text
    // landing in between would otherwise pull the player back to the bottom
    // just after they scrolled up. Only the button's state waits a frame.
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_THRESHOLD;
    stickToBottomRef.current = isNearBottom;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      setShowScrollButton(!stickToBottomRef.current);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      if (tokenRafRef.current !== null) cancelAnimationFrame(tokenRafRef.current);
    };
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    // Instant, not smooth: a smooth scroll fires scroll events part way up,
    // which would switch the follow back off while text is still streaming.
    el.scrollTop = el.scrollHeight;
    setShowScrollButton(false);
  }, []);

  // Grows the compose box as the player types multi-line messages, up to the ~2in
  // cap in ChatWindow.module.css, then scrolls internally. Collapses back to one
  // row once `input` clears (e.g. after send).
  const autoResizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
  }, []);

  useEffect(() => {
    autoResizeTextarea();
  }, [input, autoResizeTextarea]);

  const finalizeStream = useCallback(() => {
    if (tokenRafRef.current !== null) {
      cancelAnimationFrame(tokenRafRef.current);
      tokenRafRef.current = null;
    }
    const sm = streamingMsgRef.current;
    if (!sm) return;
    setMessages((prev) => [
      ...prev,
      {
        id: sm.id,
        role: 'agent' as const,
        agentType: sm.agentType,
        content: sm.content,
        flaggedNpcs: sm.flaggedNpcs,
        flaggedHpChanges: sm.flaggedHpChanges,
        timestamp: new Date(),
      },
    ]);
    streamingMsgRef.current = null;
    setStreamingMessage(null);
  }, []);

  const handleNpcAction = useCallback(
    async (npc: FlaggedNpc, action: 'add' | 'dismiss') => {
      resolvedNpcNamesRef.current.add(npc.name.toLowerCase());

      if (action === 'dismiss') {
        setNpcActionState((prev) => ({ ...prev, [npc.name]: 'resolved' }));
        return;
      }

      setNpcActionState((prev) => ({ ...prev, [npc.name]: 'adding' }));
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/npcs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: npc.name,
            race: npc.race,
            occupation: npc.occupation,
            description: npc.description,
            personality: npc.personality,
            disposition: npc.disposition,
            current_location: npc.current_location,
            known_facts: npc.known_fact
              ? [{ fact: npc.known_fact, learned_in_session: sessionId, learned_at: new Date().toISOString() }]
              : [],
          }),
        });
        setNpcActionState((prev) => ({ ...prev, [npc.name]: res.ok ? 'resolved' : 'error' }));
      } catch {
        setNpcActionState((prev) => ({ ...prev, [npc.name]: 'error' }));
      }
    },
    [campaignId, sessionId]
  );

  const handleHpChangeAction = useCallback(async (change: FlaggedHpChangeWithKey, action: 'apply' | 'dismiss') => {
    if (action === 'dismiss') {
      setHpChangeActionState((prev) => ({ ...prev, [change.key]: 'resolved' }));
      return;
    }

    setHpChangeActionState((prev) => ({ ...prev, [change.key]: 'applying' }));
    try {
      await updateCharacterHp(change.characterId, change.newHp);
      onHpChange?.(change.characterId, change.newHp);
      setHpChangeActionState((prev) => ({ ...prev, [change.key]: 'resolved' }));
    } catch {
      setHpChangeActionState((prev) => ({ ...prev, [change.key]: 'error' }));
    }
  }, [onHpChange]);

  const handleSend = useCallback(async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || isLoading) return;

    const playerMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      role: 'player',
      playerName: 'You',
      content: text,
      source: 'typed',
      timestamp: new Date(),
    };

    // Sending always jumps to the bottom and follows the reply as it streams,
    // even if the player had scrolled up to reread something.
    stickToBottomRef.current = true;
    setMessages((prev) => [...prev, playerMsg]);
    setInput('');
    setIsLoading(true);

    const currentMessages = [...messagesRef.current, playerMsg];
    // The server trims to the same limit; trimming here keeps the request small.
    const history: AgentMessage[] = currentMessages
      .filter((m) => m.role === 'player' || m.role === 'agent')
      .slice(-MAX_HISTORY_MESSAGES)
      .map((m) => {
        if (m.role === 'player') return { role: 'user' as const, content: m.content };
        const cfg = getAgentConfig(m.agentType);
        return { role: 'assistant' as const, content: `[${cfg.label}] ${m.content}` };
      });

    try {
      const response = await fetch(`/api/sessions/${sessionId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, conversationHistory: history }),
      });

      if (!response.ok || !response.body) {
        const err = await response.json().catch(() => ({ error: 'Unknown error' }));
        setMessages((prev) => [
          ...prev,
          {
            id: `msg-err-${Date.now()}`,
            role: 'system',
            content: `Error: ${(err as { error?: string }).error ?? 'Request failed'}`,
            timestamp: new Date(),
          },
        ]);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const eventText of events) {
          const parsed = parseSSEEvent(eventText);
          if (!parsed) continue;

          switch (parsed.event) {
            case 'agent_type': {
              const agentType = (parsed.data as { agentType: AgentType }).agentType;
              const id = `msg-stream-${Date.now()}`;
              const sm: StreamingMsg = { id, agentType, content: '' };
              streamingMsgRef.current = sm;
              setStreamingMessage(sm);
              break;
            }
            case 'token': {
              const chunk = (parsed.data as { text: string }).text;
              if (streamingMsgRef.current) {
                // Accumulate synchronously on the ref (so content is always
                // correct for finalizeStream/scroll math), but only flush to
                // state once per animation frame — firing setState per token
                // caused a render storm on long responses that manifested as
                // a frozen-looking chat window and a scroll position that
                // never caught up to the bottom.
                streamingMsgRef.current = {
                  ...streamingMsgRef.current,
                  content: streamingMsgRef.current.content + chunk,
                };
                if (tokenRafRef.current === null) {
                  tokenRafRef.current = requestAnimationFrame(() => {
                    tokenRafRef.current = null;
                    if (streamingMsgRef.current) setStreamingMessage(streamingMsgRef.current);
                  });
                }
              }
              break;
            }
            case 'npc_flag': {
              const npc = (parsed.data as { npc: FlaggedNpc }).npc;
              if (streamingMsgRef.current && !resolvedNpcNamesRef.current.has(npc.name.toLowerCase())) {
                const prev = streamingMsgRef.current;
                const updated = {
                  ...prev,
                  flaggedNpcs: [...(prev.flaggedNpcs ?? []), npc],
                };
                streamingMsgRef.current = updated;
                setStreamingMessage(updated);
              }
              break;
            }
            case 'hp_flag': {
              const change = (parsed.data as { change: FlaggedHpChange }).change;
              if (streamingMsgRef.current) {
                const key = `${change.characterId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
                const prev = streamingMsgRef.current;
                const updated = {
                  ...prev,
                  flaggedHpChanges: [...(prev.flaggedHpChanges ?? []), { ...change, key }],
                };
                streamingMsgRef.current = updated;
                setStreamingMessage(updated);
              }
              break;
            }
            case 'scene_media': {
              const media = (parsed.data as { media: AgentSceneMedia }).media;
              onSceneMediaUpdate?.({
                id: `scene-${Date.now()}`,
                type: media.type,
                url: media.url,
                videoId: media.videoId,
                caption: media.caption,
                source: media.source,
                timestamp: new Date(),
              });
              break;
            }
            case 'error': {
              const errorText = (parsed.data as { error: string }).error;
              if (streamingMsgRef.current) {
                const prev = streamingMsgRef.current;
                const updated = {
                  ...prev,
                  content: prev.content
                    ? `${prev.content}\n\n[Error: ${errorText}]`
                    : `[Error: ${errorText}]`,
                };
                streamingMsgRef.current = updated;
                setStreamingMessage(updated);
                finalizeStream();
              } else {
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `msg-err-${Date.now()}`,
                    role: 'system',
                    content: `Error: ${errorText}`,
                    timestamp: new Date(),
                  },
                ]);
              }
              break;
            }
            case 'done': {
              finalizeStream();
              break;
            }
          }
        }
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-err-${Date.now()}`,
          role: 'system',
          content: 'Error: Could not reach the Game Master. Please try again.',
          timestamp: new Date(),
        },
      ]);
    } finally {
      setIsLoading(false);
      if (streamingMsgRef.current) {
        finalizeStream();
      }
      onReplyComplete?.();
    }
  }, [input, isLoading, sessionId, finalizeStream, onSceneMediaUpdate, onReplyComplete]);

  // Brand-new session (no transcript yet) — auto-trigger one GM turn instead of
  // leaving the player staring at an empty feed. The GM already has the previous
  // session's summary and campaign context in its system prompt (see
  // buildSystemPrompt in lib/mcp/agents/game-master.ts), so this naturally becomes
  // a fresh opening scene for a first session or a narrated recap-into-scene for a
  // continuing one. Sent as an ordinary player message — no transcript format change.
  const autoIntroFired = useRef(false);
  useEffect(() => {
    if (initialTranscript.length > 0 || autoIntroFired.current) return;
    autoIntroFired.current = true;
    void handleSend("I'm ready to begin.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className={styles.chatWindow}>
      {/* Message feed */}
      <div className={styles.feedWrapper}>
        <div ref={feedRef} className={styles.feed} onScroll={handleFeedScroll}>
          {messages.map((msg: ChatMessage) => {
            if (msg.role === 'system') {
              const isError = msg.content.startsWith('Error:');
              return (
                <div key={msg.id} className={styles.msgSystem}>
                  <span className={`${styles.msgSystemInner}${isError ? ` ${styles.error}` : ''}`}>
                    {msg.content}
                  </span>
                </div>
              );
            }

            if (msg.role === 'agent' && msg.agentType) {
              const agent = getAgentConfig(msg.agentType);
              return (
                <div key={msg.id} className={styles.msgAgent}>
                  <span
                    className={styles.agentLabel}
                    style={{ color: agent.accent, borderColor: agent.accent + '40' }}
                  >
                    {agent.label}
                  </span>
                  <div className={styles.agentBubble}>
                    {renderMarkdown(msg.content)}
                    {msg.sceneMedia && (
                      <div className={styles.sceneIndicator}>
                        <ImageIcon size={10} />
                        Scene updated
                      </div>
                    )}
                    {msg.flaggedNpcs
                      ?.filter((npc) => npcActionState[npc.name] !== 'resolved')
                      .map((npc) => (
                        <div key={npc.name} className={styles.npcFlagCard}>
                          <div className={styles.npcFlagHeader}>
                            <span className={styles.npcFlagName}>{npc.name}</span>
                            {(npc.race || npc.occupation) && (
                              <span className={styles.npcFlagMeta}>
                                {[npc.race, npc.occupation].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </div>
                          {npc.description && (
                            <p className={styles.npcFlagDescription}>{npc.description}</p>
                          )}
                          <div className={styles.npcFlagActions}>
                            <button
                              type="button"
                              className={styles.npcFlagAdd}
                              disabled={npcActionState[npc.name] === 'adding'}
                              onClick={() => void handleNpcAction(npc, 'add')}
                            >
                              {npcActionState[npc.name] === 'adding' ? 'Adding…' : 'Add to Roster'}
                            </button>
                            <button
                              type="button"
                              className={styles.npcFlagDismiss}
                              disabled={npcActionState[npc.name] === 'adding'}
                              onClick={() => void handleNpcAction(npc, 'dismiss')}
                            >
                              Dismiss
                            </button>
                          </div>
                          {npcActionState[npc.name] === 'error' && (
                            <p className={styles.npcFlagError}>Couldn&apos;t add — try again.</p>
                          )}
                        </div>
                      ))}
                    {msg.flaggedHpChanges
                      ?.filter((change) => hpChangeActionState[change.key] !== 'resolved')
                      .map((change) => (
                        <div key={change.key} className={styles.npcFlagCard}>
                          <div className={styles.npcFlagHeader}>
                            <span className={styles.npcFlagName}>{change.characterName}</span>
                            <span className={styles.npcFlagMeta}>
                              {change.delta > 0 ? '+' : ''}
                              {change.delta} HP → {change.newHp}
                            </span>
                          </div>
                          {change.reason && (
                            <p className={styles.npcFlagDescription}>{change.reason}</p>
                          )}
                          <div className={styles.npcFlagActions}>
                            <button
                              type="button"
                              className={styles.npcFlagAdd}
                              disabled={hpChangeActionState[change.key] === 'applying'}
                              onClick={() => void handleHpChangeAction(change, 'apply')}
                            >
                              {hpChangeActionState[change.key] === 'applying' ? 'Applying…' : 'Apply'}
                            </button>
                            <button
                              type="button"
                              className={styles.npcFlagDismiss}
                              disabled={hpChangeActionState[change.key] === 'applying'}
                              onClick={() => void handleHpChangeAction(change, 'dismiss')}
                            >
                              Dismiss
                            </button>
                          </div>
                          {hpChangeActionState[change.key] === 'error' && (
                            <p className={styles.npcFlagError}>Couldn&apos;t apply — try again.</p>
                          )}
                        </div>
                      ))}
                  </div>
                  <span className={styles.msgTimestamp}>{relativeTime(msg.timestamp)}</span>
                </div>
              );
            }

            if (msg.role === 'oracle') {
              return (
                <div key={msg.id} className={styles.msgOracle}>
                  <span className={styles.oracleLabel}>Oracle</span>
                  <div className={styles.oracleBubble}>{renderMarkdown(msg.content)}</div>
                  <span className={styles.msgTimestamp}>{relativeTime(msg.timestamp)}</span>
                </div>
              );
            }

            // Player message
            return (
              <div key={msg.id} className={styles.msgPlayer}>
                <span className={styles.playerName}>{msg.playerName}</span>
                <div className={styles.playerBubble}>{renderMarkdown(msg.content)}</div>
                <div className={styles.playerMeta}>
                  {msg.source === 'discord_voice' ? (
                    <Mic size={10} color="var(--ivory-dim)" />
                  ) : (
                    <Keyboard size={10} color="var(--ivory-dim)" />
                  )}
                  <span className={styles.msgTimestamp}>{relativeTime(msg.timestamp)}</span>
                </div>
              </div>
            );
          })}

          {/* Streaming message — builds up token by token */}
          {streamingMessage && (
            <div className={styles.msgAgent}>
              <span
                className={styles.agentLabel}
                style={{
                  color: getAgentConfig(streamingMessage.agentType).accent,
                  borderColor: getAgentConfig(streamingMessage.agentType).accent + '40',
                }}
              >
                {getAgentConfig(streamingMessage.agentType).label}
              </span>
              <div
                className={`${styles.agentBubble}${!streamingMessage.content ? ` ${styles.loading}` : ''}`}
              >
                {streamingMessage.content ? renderMarkdown(streamingMessage.content) : '▍'}
              </div>
            </div>
          )}

          {/* Loading indicator — shown only before agent_type event arrives */}
          {isLoading && !streamingMessage && (
            <div className={styles.msgAgent}>
              <span
                className={styles.agentLabel}
                style={{ color: DEFAULT_AGENT.accent, borderColor: DEFAULT_AGENT.accent + '40' }}
              >
                {DEFAULT_AGENT.label}
              </span>
              <div className={`${styles.agentBubble} ${styles.loading}`}>▍</div>
            </div>
          )}
        </div>

        {showScrollButton && (
          <button
            className={styles.scrollToBottomBtn}
            onClick={scrollToBottom}
            aria-label="Scroll to latest message"
            type="button"
          >
            <ChevronDown size={18} />
          </button>
        )}
      </div>

      {/* Input bar */}
      <div className={styles.inputBar}>
        <textarea
          ref={textareaRef}
          className={styles.inputTextarea}
          value={input}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="What do you do..."
          maxLength={MAX_MESSAGE_LENGTH}
          rows={1}
          disabled={isLoading}
        />
        <button
          className={styles.sendBtn}
          onClick={() => void handleSend()}
          type="button"
          aria-label="Send"
          disabled={isLoading}
        >
          <Send size={16} />
        </button>
      </div>
    </div>
  );
}
