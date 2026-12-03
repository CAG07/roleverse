-- A player could insert campaign-scoped embeddings into any campaign whose id
-- they knew: the policy checked only that the row was theirs. The campaign's
-- owner can read every row for their campaign, so those rows would reach the
-- owner's Game Master and Rules Arbiter. Require that the player owns the
-- campaign too, matching the npcs, campaign_locations and module_map_scans
-- insert policies. Baseline rows (campaign_id IS NULL) stay service-role only.

DROP POLICY IF EXISTS "Users can create embeddings" ON public.campaign_embeddings;
CREATE POLICY "Users can create embeddings"
  ON public.campaign_embeddings FOR INSERT
  WITH CHECK (
    campaign_id IS NOT NULL
    AND auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_id
        AND c.owner_id = auth.uid()
    )
  );
