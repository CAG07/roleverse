// app/api/sessions/[sessionId]/message/route.ts
// POST /api/sessions/[sessionId]/message — route a player message to the correct agent via Haiku,
// then stream the response as Server-Sent Events.

import { NextRequest, NextResponse } from 'next/server';

import { prepareGameMasterTurn, streamGameMasterAgent } from '@/lib/mcp/agents/game-master';
import { streamLoreKeeperAgent } from '@/lib/mcp/agents/lore-keeper';
import { streamRulesArbiterAgent } from '@/lib/mcp/agents/rules-arbiter';
import { likelyGameMaster, routeMessage } from '@/lib/mcp/coordinator';
import { buildPartyContext } from '@/lib/mcp/context/party-context';
import { registerRollDiceTool } from '@/lib/mcp/tools/roll-dice';
import { registerRollComplicationTool } from '@/lib/mcp/tools/roll-complication';
import type { AgentMessage, AgentStreamResult, MCPContext } from '@/lib/mcp/types';
import { formatSSE } from '@/lib/sse';
import { createClient } from '@/lib/supabase/server';
import { MAX_MESSAGE_LENGTH, MESSAGE_DAILY_LIMIT } from '@/lib/sessions/rate-limit';
import { buildTranscriptEntries } from '@/lib/sessions/build-transcript-entry';
import { sanitizeConversationHistory, withoutCurrentMessage } from '@/lib/sessions/history';
import { createLabelStripper } from '@/lib/sessions/agent-label';
import { clientErrorMessage } from '@/lib/security/client-error';

// Register MCP tools on module load (runs once per cold start)
registerRollDiceTool();
registerRollComplicationTool();

interface MessageRequestBody {
  message: string;
  conversationHistory?: AgentMessage[];
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;
  // When the player sent the message (the reply's entry gets the time it finished).
  const receivedMs = Date.now();
  const receivedAt = new Date(receivedMs).toISOString();
  // Where the time goes before the first word appears (logged once per reply).
  const timing: { checked: number; routed: number; firstText: number | null } = {
    checked: receivedMs,
    routed: receivedMs,
    firstText: null,
  };

  // --- Auth ---
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // --- Look up session (RLS enforces ownership) ---
  const { data: session, error: sessionError } = await supabase
    .from('sessions')
    .select('id, campaign_id, user_id, ended_at')
    .eq('id', sessionId)
    .eq('user_id', user.id)
    .single();

  if (sessionError || !session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (session.ended_at) {
    return NextResponse.json({ error: 'Session has ended' }, { status: 400 });
  }

  // --- Look up campaign for gameSystem and AI Assist availability ---
  const { data: campaign, error: campaignError } = await supabase
    .from('campaigns')
    .select('id, game_system, ai_assist_enabled')
    .eq('id', session.campaign_id)
    .single();

  if (campaignError || !campaign) {
    return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
  }

  if (!campaign.ai_assist_enabled) {
    return NextResponse.json({ error: 'AI Assist is disabled for this campaign' }, { status: 403 });
  }

  // --- Parse body ---
  let body: MessageRequestBody;
  try {
    body = (await request.json()) as MessageRequestBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { message, conversationHistory } = body;
  if (typeof message !== 'string' || !message.trim()) {
    return NextResponse.json({ error: 'Missing required field: message' }, { status: 400 });
  }
  if (conversationHistory !== undefined && !Array.isArray(conversationHistory)) {
    return NextResponse.json({ error: 'conversationHistory must be an array' }, { status: 400 });
  }
  // Keep only well-formed messages, whatever the client sends, without the
  // current message the client puts at the end (agents add it themselves).
  const history = withoutCurrentMessage(sanitizeConversationHistory(conversationHistory ?? []), message);
  if (message.length > MAX_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: `Messages can be up to ${MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters. Try splitting this one up.` },
      { status: 400 }
    );
  }

  // --- Enforce per-user daily message cap, only once the request is valid,
  // so refused requests spend nothing. Fails open on RPC error: a DB hiccup
  // must never lock a real player out mid-session. ---
  // No arguments: the RPC derives the acting user from auth.uid() and
  // enforces a hardcoded cap server-side, in SQL — see
  // supabase/migrations/20260913000000_message_rate_limits.sql for why
  // neither is a caller-supplied parameter. MESSAGE_DAILY_LIMIT here is
  // display text only; keep it in sync with that migration's literal by hand.
  const { data: newRateCount, error: rateLimitError } =
    await supabase.rpc('increment_message_rate_limit');
  if (rateLimitError) {
    console.warn('[rate-limit] RPC failed, failing open:', rateLimitError);
  } else if (newRateCount === null) {
    return NextResponse.json(
      {
        error: `You've reached today's message limit (${MESSAGE_DAILY_LIMIT}). It resets at midnight UTC.`,
      },
      { status: 429 }
    );
  }

  timing.checked = Date.now();

  // --- Build MCP context ---
  const mcpContext: MCPContext = {
    campaignId: session.campaign_id as string,
    gameSystem: campaign.game_system as string,
    userId: user.id,
  };

  // --- Route via Haiku coordinator + resolve party context, once, in parallel ---
  // (runs before stream opens; party context is passed to whichever agent handles
  // the message so routing doesn't determine whether the agent can see the party).
  // The Game Master's lookups start at the same time when the message looks
  // like one for it (no rules or recall keywords), so they overlap routing. A
  // rules or recall question skips them: they include paid embedding calls
  // and a map download the other agents don't use. If the router disagrees
  // with the guess, the early lookups are dropped (they only read) or the
  // Game Master's are done after routing, as before.
  const partyContextLookup = buildPartyContext(session.campaign_id as string);
  const gameMasterPrep = likelyGameMaster(message)
    ? prepareGameMasterTurn(message, mcpContext, history, partyContextLookup)
    : undefined;
  const [agentRole, partyContext] = await Promise.all([routeMessage(message), partyContextLookup]);
  timing.routed = Date.now();
  console.log(`[router] "${message.slice(0, 80)}" -> ${agentRole}`);

  const encoder = new TextEncoder();
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const onAbort = () => {
        cancelled = true;
        try { controller.close(); } catch { /* ignore */ }
      };
      request.signal.addEventListener('abort', onAbort);

      function emit(event: string, data: unknown) {
        if (cancelled) return;
        try {
          controller.enqueue(encoder.encode(formatSSE(event, data)));
        } catch {
          cancelled = true;
        }
      }

      let fullContent = '';
      // An agent label the model copied from the history ("[Game Master] …")
      // is removed before anything is shown or saved.
      const labels = createLabelStripper();
      const sendText = (text: string) => {
        if (!text) return;
        if (!fullContent) timing.firstText = Date.now();
        fullContent += text;
        emit('token', { text });
      };
      const logTiming = (outcome: string) =>
        console.info(
          `[timing] ${agentRole} (${outcome}): checks ${timing.checked - receivedMs}ms, routing ` +
            `${timing.routed - timing.checked}ms, first text after ` +
            `${timing.firstText ? timing.firstText - receivedMs : '-'}ms, whole reply ${Date.now() - receivedMs}ms`
        );

      try {
        emit('agent_type', { agentType: agentRole });

        // --- Select streaming generator ---
        let agentGen: AsyncGenerator<string, AgentStreamResult, undefined>;
        switch (agentRole) {
          case 'game_master':
            agentGen = streamGameMasterAgent(message, mcpContext, history, partyContext, gameMasterPrep);
            break;
          case 'rules_arbiter':
            agentGen = streamRulesArbiterAgent(
              message,
              mcpContext,
              history,
              partyContext
            );
            break;
          case 'lore_keeper':
            agentGen = streamLoreKeeperAgent(
              message,
              mcpContext,
              history,
              partyContext
            );
            break;
          default:
            emit('error', { error: `Unknown agent role: "${agentRole}"` });
            return;
        }

        // --- Stream tokens (manual iteration to capture the generator's return value) ---
        const iterator = agentGen[Symbol.asyncIterator]();
        let step = await iterator.next();
        while (!step.done) {
          sendText(labels.push(step.value));
          step = await iterator.next();
        }
        sendText(labels.flush());
        logTiming('done');

        const result = step.value;
        if (result.flaggedNpcs?.length) {
          for (const npc of result.flaggedNpcs) {
            emit('npc_flag', { npc });
          }
        }
        if (result.flaggedHpChanges?.length) {
          for (const change of result.flaggedHpChanges) {
            emit('hp_flag', { change });
          }
        }
        if (result.sceneMedia) {
          emit('scene_media', { media: result.sceneMedia });
        }

        // --- Persist transcript ---
        // Appended atomically via RPC (transcript = transcript || entries in a single
        // UPDATE) instead of SELECT-then-UPDATE, so overlapping requests for the same
        // session (double-submit, multiple tabs) can't silently overwrite each other's turn.
        {
          const now = new Date().toISOString();
          const { error: transcriptError } = await supabase.rpc('append_session_transcript', {
            p_session_id: sessionId,
            p_entries: buildTranscriptEntries(message, agentRole, fullContent, now, receivedAt),
          });
          if (transcriptError) {
            console.warn('[transcript] Failed to save transcript entry:', transcriptError);
          }
        }

        emit('done', {});
      } catch (err) {
        const errMsg = clientErrorMessage(err, 'The response was interrupted. Please try again.', 'agent stream');
        // Text still held back while checking for a label belongs in the saved part.
        sendText(labels.flush());
        logTiming('failed');

        if (fullContent) {
          const now = new Date().toISOString();
          const { error: transcriptError } = await supabase.rpc('append_session_transcript', {
            p_session_id: sessionId,
            p_entries: buildTranscriptEntries(message, agentRole, fullContent + ' [truncated]', now, receivedAt),
          });
          if (transcriptError) {
            // already in error path — log only, don't let this mask the original error
            console.warn('[transcript] Failed to save truncated transcript entry:', transcriptError);
          }
        }

        emit('error', { error: errMsg });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
