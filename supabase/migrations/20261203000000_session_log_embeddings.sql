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
