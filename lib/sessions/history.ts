// lib/sessions/history.ts
// Limits how much of the current session's chat is sent to the AI each turn.

import type { AgentMessage } from '@/lib/mcp/types';

/**
 * The most recent chat messages sent with each turn (about 15 exchanges).
 * Earlier play still reaches the agents through the previous-session summary,
 * stored NPCs, the saved map position, and the Lore Keeper's own read of the
 * session transcript. The stored transcript itself is never trimmed.
 */
export const MAX_HISTORY_MESSAGES = 30;

function isAgentMessage(entry: unknown): entry is AgentMessage {
  if (typeof entry !== 'object' || entry === null) return false;
  const { role, content } = entry as Record<string, unknown>;
  return (role === 'user' || role === 'assistant') && typeof content === 'string';
}

/**
 * Keeps the last MAX_HISTORY_MESSAGES well-formed messages, starting on a
 * player message (the API needs the first message to come from the user).
 */
export function trimConversationHistory(history: unknown[]): AgentMessage[] {
  const recent = history
    .filter(isAgentMessage)
    .slice(-MAX_HISTORY_MESSAGES)
    .map(({ role, content }) => ({ role, content }));
  const firstUser = recent.findIndex((m) => m.role === 'user');
  return firstUser === -1 ? [] : recent.slice(firstUser);
}
