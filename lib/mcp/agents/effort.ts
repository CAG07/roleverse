// lib/mcp/agents/effort.ts
// How much the chat agents think before replying. Current models think before
// they write, and that thinking is most of the wait before a reply's first
// word: on Claude Sonnet 5.5, medium effort took 4–7 seconds per reply where
// the earlier Sonnet 4.5 (no thinking) started within a second or two. Low
// effort keeps thinking short and skips it on simple turns.
//
// The Game Master stays at medium: it reads the printed map every turn, and
// directions and exits are worth the thinking. The Rules Arbiter, Lore Keeper
// and Oracle don't read maps and run at low. Vercel settings change either
// without a code change: ANTHROPIC_GM_EFFORT for the Game Master,
// ANTHROPIC_AGENT_EFFORT for the others (low, medium or high).
//
// Effort is sent on every chat agent's call, so ANTHROPIC_MODEL and
// ANTHROPIC_GM_MODEL must be models that accept it (Claude Sonnet 5.5 and
// other current models do; some older ones reject the request).

export type AgentEffort = 'low' | 'medium' | 'high';

const EFFORTS: AgentEffort[] = ['low', 'medium', 'high'];

/** The effort named by an environment setting, or `fallback` when it's unset or not one of low/medium/high. */
export function effortFromEnv(value: string | undefined, fallback: AgentEffort = 'low'): AgentEffort {
  const effort = value?.trim().toLowerCase();
  return EFFORTS.includes(effort as AgentEffort) ? (effort as AgentEffort) : fallback;
}

/** output_config for the Game Master's calls: medium unless ANTHROPIC_GM_EFFORT says otherwise. */
export function gameMasterOutputConfig(): { effort: AgentEffort } {
  return { effort: effortFromEnv(process.env.ANTHROPIC_GM_EFFORT, 'medium') };
}

/** output_config for the Rules Arbiter, Lore Keeper and Oracle. */
export function agentOutputConfig(): { effort: AgentEffort } {
  return { effort: effortFromEnv(process.env.ANTHROPIC_AGENT_EFFORT) };
}

/**
 * The Game Master's thinking setting. Claude Sonnet 5.5 thinks before every
 * reply by default, which is most of the wait before its first word (4–7 s
 * where Sonnet 4.5 began within a second or two). `between_tools` turns that
 * up-front thinking off, so the reply starts streaming at once.
 *
 * ANTHROPIC_GM_THINKING: unset or "off" turns it off; "adaptive" keeps the
 * model's own thinking (stronger map reasoning, slower start). Only sent to
 * Claude Sonnet 5.5, the one model that accepts `between_tools`; any other
 * model keeps its default. Effort stays at high or below (the most this file
 * allows), as `between_tools` requires.
 */
export function gameMasterThinking(
  model: string,
  setting: string | undefined = process.env.ANTHROPIC_GM_THINKING
): { thinking: { type: 'between_tools' } } | Record<string, never> {
  const choice = setting?.trim().toLowerCase();
  if (choice === 'adaptive') return {};
  return model.startsWith('claude-sonnet-5-5') ? { thinking: { type: 'between_tools' } } : {};
}
