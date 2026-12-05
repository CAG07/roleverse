// lib/mcp/agents/effort.ts
// How much the chat agents think before replying. Current models think before
// they write, and that thinking is most of the wait before a reply's first
// word: on Claude Sonnet 5.5, medium effort took 4–7 seconds per reply where
// the earlier Sonnet 4.5 (no thinking) started within a second or two. Low
// effort keeps thinking short and skips it on simple turns.
//
// Low by default. A Vercel environment setting raises it without a code
// change if replies get careless: ANTHROPIC_GM_EFFORT for the Game Master,
// ANTHROPIC_AGENT_EFFORT for the Rules Arbiter, Lore Keeper and Oracle
// (low, medium or high).

export type AgentEffort = 'low' | 'medium' | 'high';

const EFFORTS: AgentEffort[] = ['low', 'medium', 'high'];

/** The effort named by an environment setting, or `fallback` when it's unset or not one of low/medium/high. */
export function effortFromEnv(value: string | undefined, fallback: AgentEffort = 'low'): AgentEffort {
  const effort = value?.trim().toLowerCase();
  return EFFORTS.includes(effort as AgentEffort) ? (effort as AgentEffort) : fallback;
}

/** output_config for the Game Master's calls. */
export function gameMasterOutputConfig(): { effort: AgentEffort } {
  return { effort: effortFromEnv(process.env.ANTHROPIC_GM_EFFORT) };
}

/** output_config for the Rules Arbiter, Lore Keeper and Oracle. */
export function agentOutputConfig(): { effort: AgentEffort } {
  return { effort: effortFromEnv(process.env.ANTHROPIC_AGENT_EFFORT) };
}
