-- Per-user daily caps on every AI-backed endpoint besides chat messages
-- (which keep their own increment_message_rate_limit, 75/day).
--
-- The older per-campaign counters (campaigns.character_generation_count,
-- npc_generation_count, oracle_consult_count) reset whenever a player makes a
-- new campaign, and session summaries, module indexing and map reading had no
-- cap at all. Every AI call is billed to the app's single Anthropic key, so
-- this adds one per-user, per-calendar-day limit per action on top of them.
--
-- Same shape as message_rate_limits (20260913000000_message_rate_limits.sql):
-- a natural (user, day, action) key so no cron reset is needed, one atomic
-- UPSERT, no client write policy, and a SECURITY DEFINER function that trusts
-- nothing from the caller except which action is being consumed.

CREATE TABLE IF NOT EXISTS public.ai_usage_daily (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  action TEXT NOT NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, action)
);

ALTER TABLE public.ai_usage_daily ENABLE ROW LEVEL SECURITY;

-- SELECT only. No client INSERT/UPDATE/DELETE policy: a client-writable
-- counter would let a player reset their own usage through PostgREST.
DROP POLICY IF EXISTS "Users can view own AI usage rows" ON public.ai_usage_daily;
CREATE POLICY "Users can view own AI usage rows"
  ON public.ai_usage_daily FOR SELECT
  USING (auth.uid() = user_id);

-- Consume one unit of p_action for the calling user. The user comes from
-- auth.uid() and the cap is a literal in the CASE below; the caller only picks
-- which action, never whose row or how high the cap is. An unknown action
-- raises instead of silently creating an uncapped counter.
-- Returns the new count, or NULL when today's cap was already reached.
-- Keep the caps in sync with AI_DAILY_QUOTAS (lib/usage/quota.ts, display
-- text only) by hand; changing a cap means a new migration that replaces
-- this function.
CREATE OR REPLACE FUNCTION public.consume_ai_quota(p_action TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_cap INTEGER;
  v_count INTEGER;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'consume_ai_quota: not authenticated';
  END IF;

  v_cap := CASE p_action
    WHEN 'character_generate' THEN 10
    WHEN 'npc_generate' THEN 15
    WHEN 'oracle_consult' THEN 20
    WHEN 'session_summary' THEN 10
    WHEN 'module_ingest' THEN 5
    WHEN 'map_scan_start' THEN 10
    WHEN 'map_page_read' THEN 60
    ELSE NULL
  END;

  IF v_cap IS NULL THEN
    RAISE EXCEPTION 'consume_ai_quota: unknown action %', p_action;
  END IF;

  INSERT INTO public.ai_usage_daily AS u (user_id, day, action, usage_count)
  VALUES (v_user, CURRENT_DATE, p_action, 1)
  ON CONFLICT (user_id, day, action)
  DO UPDATE SET usage_count = u.usage_count + 1
  WHERE u.usage_count < v_cap
  RETURNING u.usage_count INTO v_count;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota(TEXT) TO authenticated;

COMMENT ON TABLE public.ai_usage_daily IS
  'Per-user, per-calendar-day (UTC) usage counter for AI-backed actions other than chat messages. Written only by consume_ai_quota(); caps mirrored for display in lib/usage/quota.ts.';
