-- supabase/tests/rls_policies.sql
-- pgTAP tests to verify Row Level Security policies are correctly configured.
-- Run with: supabase test db

BEGIN;

SELECT plan(37);

-- ============================================================================
-- 1. Verify RLS is enabled on every table in the public schema
--
-- Dynamic, schema-wide check — replaces the old per-table hardcoded list
-- (13 individual assertions) so a newly added table without RLS fails this
-- test automatically instead of silently going unchecked.
-- ============================================================================

SELECT is_empty(
  $$
    SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace
      AND relkind IN ('r', 'p')
      AND relrowsecurity = false
  $$,
  'No table in public schema has RLS disabled'
);

-- ============================================================================
-- 1b. pgvector match function config — threshold 0.3, operator(extensions.<=>),
-- no JOIN to embedding_generations. Guards against silent RAG regressions.
-- ============================================================================

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) LIKE '%operator(extensions.<=>)%'
    FROM pg_proc p
    WHERE p.proname = 'match_rules_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_rules_embeddings uses operator(extensions.<=>)'
);

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) LIKE '%0.3%'
    FROM pg_proc p
    WHERE p.proname = 'match_rules_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_rules_embeddings default threshold is 0.3'
);

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) NOT LIKE '%embedding_generations%'
    FROM pg_proc p
    WHERE p.proname = 'match_rules_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_rules_embeddings does not join embedding_generations'
);

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) LIKE '%operator(extensions.<=>)%'
    FROM pg_proc p
    WHERE p.proname = 'match_campaign_priority_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_campaign_priority_embeddings uses operator(extensions.<=>)'
);

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) LIKE '%0.3%'
    FROM pg_proc p
    WHERE p.proname = 'match_campaign_priority_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_campaign_priority_embeddings default threshold is 0.3'
);

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) NOT LIKE '%embedding_generations%'
    FROM pg_proc p
    WHERE p.proname = 'match_campaign_priority_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_campaign_priority_embeddings does not join embedding_generations'
);

-- ============================================================================
-- 2. Verify campaigns uses owner_id (not user_id)
-- ============================================================================

SELECT ok(
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'campaigns'
      AND column_name = 'owner_id'
  ),
  'campaigns table has owner_id column'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'campaigns'
      AND column_name = 'user_id'
  ),
  'campaigns table does NOT have user_id column (renamed to owner_id)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'campaigns'
      AND column_name = 'current_map_position'
      AND data_type = 'jsonb'
  ),
  'campaigns has a jsonb current_map_position column (party position on module maps)'
);

-- ============================================================================
-- 3. Verify expected RLS policies exist on each table
-- ============================================================================

-- campaigns policies
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaigns'
      AND policyname = 'Members can view joined campaigns'
  ),
  'campaigns has "Members can view joined campaigns" SELECT policy'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaigns'
      AND policyname = 'Users can create own campaigns'
      AND cmd = 'INSERT'
  ),
  'campaigns has INSERT policy using owner_id'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaigns'
      AND policyname = 'Users can update own campaigns'
      AND cmd = 'UPDATE'
  ),
  'campaigns has UPDATE policy using owner_id'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaigns'
      AND policyname = 'Users can delete own campaigns'
      AND cmd = 'DELETE'
  ),
  'campaigns has DELETE policy using owner_id'
);

-- campaign_members policies
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_members'
      AND policyname = 'Members can view fellow members'
  ),
  'campaign_members has SELECT policy'
);

-- ============================================================================
-- 6. Verify get_my_campaign_ids() helper function exists (RLS recursion fix)
-- ============================================================================

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname = 'get_my_campaign_ids'
      AND pronamespace = 'public'::regnamespace
  ),
  'get_my_campaign_ids() function exists in public schema'
);

SELECT ok(
  (
    SELECT prosecdef FROM pg_proc
    WHERE proname = 'get_my_campaign_ids'
      AND pronamespace = 'public'::regnamespace
  ),
  'get_my_campaign_ids() is SECURITY DEFINER'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_members'
      AND policyname = 'Campaign owner can add members'
      AND cmd = 'INSERT'
  ),
  'campaign_members has INSERT policy (owner only)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_members'
      AND policyname = 'Owner can remove or member can leave'
      AND cmd = 'DELETE'
  ),
  'campaign_members has DELETE policy (owner or self)'
);

-- scene_media policies (implicit membership model)
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'scene_media'
      AND policyname = 'scene_media_select_member'
      AND cmd = 'SELECT'
  ),
  'scene_media has SELECT policy (implicit membership via characters)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'scene_media'
      AND policyname = 'scene_media_insert_owner'
      AND cmd = 'INSERT'
  ),
  'scene_media has INSERT policy (owner only)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'scene_media'
      AND policyname = 'scene_media_delete_owner'
      AND cmd = 'DELETE'
  ),
  'scene_media has DELETE policy (owner only)'
);

-- workshop_resources / workshop_submissions policies
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'workshop_resources'
      AND policyname = 'Anyone can view workshop resources'
      AND cmd = 'SELECT'
  ),
  'workshop_resources has public SELECT policy'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'workshop_submissions'
      AND policyname = 'Users can view own submissions'
      AND cmd = 'SELECT'
  ),
  'workshop_submissions has SELECT policy (own rows only)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'workshop_submissions'
      AND policyname = 'Users can create own submissions'
      AND cmd = 'INSERT'
  ),
  'workshop_submissions has INSERT policy (own rows only)'
);

-- ============================================================================
-- 4. Verify scene_media SELECT policy uses characters table (not campaign_members)
-- ============================================================================

SELECT ok(
  (
    SELECT qual::text LIKE '%characters%'
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'scene_media'
      AND policyname = 'scene_media_select_member'
  ),
  'scene_media SELECT policy references characters table (implicit membership)'
);

SELECT ok(
  (
    SELECT qual::text LIKE '%owner_id%'
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'scene_media'
      AND policyname = 'scene_media_select_member'
  ),
  'scene_media SELECT policy references owner_id (DM access)'
);

-- ============================================================================
-- 4b. campaign_videos — owner-scoped SELECT, INSERT gated on campaign
-- ownership, and an explicit DELETE policy (without one, .delete() silently
-- removes nothing under RLS).
-- ============================================================================

SELECT ok(
  (
    SELECT qual::text LIKE '%owner_id%'
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_videos' AND cmd = 'SELECT'
  ),
  'campaign_videos SELECT policy is scoped to owner_id'
);

SELECT ok(
  (
    SELECT with_check::text LIKE '%campaigns%'
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_videos' AND cmd = 'INSERT'
  ),
  'campaign_videos INSERT policy checks campaign ownership'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_videos' AND cmd = 'DELETE'
  ),
  'campaign_videos has a DELETE policy'
);

-- ============================================================================
-- 4b2. campaign_embeddings INSERT — the campaign must belong to the player, so
-- nobody can add content another player's agents would read.
-- ============================================================================

SELECT ok(
  (
    SELECT with_check::text LIKE '%campaigns%'
       AND with_check::text LIKE '%owner_id%'
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'campaign_embeddings' AND cmd = 'INSERT'
  ),
  'campaign_embeddings INSERT policy checks campaign ownership'
);

-- ============================================================================
-- 4c. sessions DELETE — owner only, ended sessions only, campaign ownership
-- checked (the live session can't be deleted out from under the chat).
-- ============================================================================

SELECT ok(
  (
    SELECT qual::text LIKE '%user_id%'
       AND qual::text LIKE '%ended_at IS NOT NULL%'
       AND qual::text LIKE '%campaigns%'
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sessions' AND cmd = 'DELETE'
  ),
  'sessions DELETE policy is owner-scoped, ended-only, and checks campaign ownership'
);

-- ============================================================================
-- 5. Verify handle_new_campaign trigger exists
-- ============================================================================

SELECT ok(
  EXISTS (
    SELECT 1 FROM information_schema.triggers
    WHERE event_object_schema = 'public'
      AND event_object_table = 'campaigns'
      AND trigger_name = 'on_campaign_created'
  ),
  'on_campaign_created trigger exists on campaigns table'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname = 'handle_new_campaign'
      AND pronamespace = 'public'::regnamespace
  ),
  'handle_new_campaign function exists'
);

-- ============================================================================
-- 6. Past-session excerpts can be indexed
-- ============================================================================

SELECT ok(
  pg_get_constraintdef(
    (SELECT oid FROM pg_constraint WHERE conname = 'campaign_embeddings_source_type_check')
  ) LIKE '%session_log%',
  'campaign_embeddings source_type allows session_log'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.campaign_embeddings'::regclass
      AND contype = 'f'
      AND confrelid = 'public.sessions'::regclass
      AND confdeltype = 'c'
  ),
  'campaign_embeddings session excerpts are deleted with their session'
);

SELECT ok(
  (
    SELECT pg_get_functiondef(p.oid) LIKE '%session_log%'
    FROM pg_proc p
    WHERE p.proname = 'match_rules_embeddings' AND p.pronamespace = 'public'::regnamespace
  ),
  'match_rules_embeddings leaves out session excerpts'
);

SELECT * FROM finish();

ROLLBACK;
