-- Character portraits: let a player replace or remove their own portrait
-- images in the character-avatars bucket. Upload (INSERT) and read (SELECT)
-- policies already exist (20250101000000_initial_schema.sql,
-- 20260809000000_security_hardening.sql); without these, a replaced portrait's
-- old file could never be deleted. Same scope as the INSERT policy: the
-- user's own top-level folder only.

DROP POLICY IF EXISTS "Users can update own avatars" ON storage.objects;
CREATE POLICY "Users can update own avatars"
  ON storage.objects FOR UPDATE
  USING (
    bucket_id = 'character-avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'character-avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Users can delete own avatars" ON storage.objects;
CREATE POLICY "Users can delete own avatars"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'character-avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
