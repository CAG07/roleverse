// lib/sessions/history.ts
// Cleans the chat history the browser sends with each message. The whole
// session is kept (nothing is trimmed); the Game Master caches it instead.

import type { AgentMessage } from '@/lib/mcp/types';

function isAgentMessage(entry: unknown): entry is AgentMessage {
  if (typeof entry !== 'object' || entry === null) return false;
  const { role, content } = entry as Record<string, unknown>;
  return (role === 'user' || role === 'assistant') && typeof content === 'string';
}

/**
 * Keeps only well-formed messages, starting on a player message (the API
 * needs the first message to come from the user).
 */
export function sanitizeConversationHistory(history: unknown[]): AgentMessage[] {
  const clean = history.filter(isAgentMessage).map(({ role, content }) => ({ role, content }));
  const firstUser = clean.findIndex((m) => m.role === 'user');
  return firstUser === -1 ? [] : clean.slice(firstUser);
}
