-- Searchable past sessions. When a session ends, its transcript is split into
-- excerpts and indexed in campaign_embeddings as source_type 'session_log', so
-- the Game Master and Lore Keeper can recall exact details from any earlier
-- session, not just the latest summary. sessions.log_indexed_at records which
-- sessions are indexed, so older sessions are backfilled on later session ends.
--
-- Extends the source_type allow-list the same way as
-- 20260820010000_oracle_solo_play.sql (drop and recreate the named check).

ALTER TABLE public.campaign_embeddings
  DROP CONSTRAINT IF EXISTS campaign_embeddings_source_type_check;

ALTER TABLE public.campaign_embeddings
  ADD CONSTRAINT campaign_embeddings_source_type_check
  CHECK (source_type IN ('baseline', 'house_rule', 'user_pdf', 'user_notes', 'oracle_ref', 'session_log'));

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS log_indexed_at timestamptz;

-- Each session excerpt belongs to its session: deleting the session deletes
-- its excerpts, and an indexing run that finishes after the session was
-- deleted fails its insert instead of leaving searchable orphans.
ALTER TABLE public.campaign_embeddings
  ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES public.sessions(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS campaign_embeddings_session_id_idx
  ON public.campaign_embeddings (session_id)
  WHERE session_id IS NOT NULL;

ALTER TABLE public.campaign_embeddings
  ADD CONSTRAINT campaign_embeddings_session_log_has_session
  CHECK (source_type <> 'session_log' OR session_id IS NOT NULL);

-- Rules search must never return session excerpts: they are player and agent
-- chat, not rules, and would compete with rule text for result slots. Same
-- definition as 20260809000000_security_hardening.sql plus one filter.
-- (ce.source_type is qualified: source_type is also an OUT column here.)
CREATE OR REPLACE FUNCTION public.match_rules_embeddings(
  query_embedding extensions.vector(512),
  query_game_system TEXT,
  query_campaign_id UUID DEFAULT NULL,
  match_threshold FLOAT DEFAULT 0.3,
  match_count INT DEFAULT 8
)
RETURNS TABLE (
  id UUID,
  content TEXT,
  metadata JSONB,
  source_type TEXT,
  similarity FLOAT
)
LANGUAGE plpgsql STABLE
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT
    ce.id,
    ce.content,
    ce.metadata,
    ce.source_type,
    (1 - (ce.embedding operator(extensions.<=>) query_embedding))::FLOAT AS similarity
  FROM public.campaign_embeddings ce
  WHERE ce.game_system = query_game_system
    AND (ce.campaign_id IS NULL OR ce.campaign_id = query_campaign_id)
    AND ce.source_type <> 'session_log'
    AND (1 - (ce.embedding operator(extensions.<=>) query_embedding)) > match_threshold
  ORDER BY ce.embedding operator(extensions.<=>) query_embedding
  LIMIT match_count;
END;
$$;
