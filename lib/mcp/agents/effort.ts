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
