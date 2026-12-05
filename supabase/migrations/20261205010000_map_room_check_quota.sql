-- Adds a daily cap for map room checks: after a map page is read, every room
-- is read again on its own with one vision call (lib/rag/map-room-check.ts).
-- One unit per room checked, 300 a day per user: enough to re-scan a large
-- module in a day. Rooms over the cap wait unchecked, and the scan continues
-- from where it stopped the next day.
--
-- Replaces consume_ai_quota from 20261130000000_ai_usage_quotas.sql with the
-- same body plus the new action. Keep in sync with AI_DAILY_QUOTAS
-- (lib/usage/quota.ts, display text only).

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
    WHEN 'map_room_check' THEN 300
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
