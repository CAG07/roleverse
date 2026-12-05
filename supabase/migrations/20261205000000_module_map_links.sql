-- How an uploaded file's maps relate to same-named maps in other uploads.
-- Everything uploaded to Modules & Files is canon, and a later upload can be
-- an extra section of an earlier map, a redraw of it, or a different map with
-- the same name. That is never decided on a guess: the owner chooses per map
-- in the Modules & Files panel, and the choice is kept here, on the newer
-- file's scan (lib/rag/map-links.ts):
--
--   { "<pageNumber>|<mapLabel>": { "mode": "add" | "replace" | "separate",
--                                   "target": { "fileName", "pageNumber", "mapLabel" } | null,
--                                   "name": "<map name, for separate>" } }
--
-- Kept when the file is re-scanned (claimNewScan doesn't touch it); deleted
-- with the file's scan row, which brings back any map it replaced.
-- Additive; existing RLS on module_map_scans covers it.

ALTER TABLE public.module_map_scans
  ADD COLUMN IF NOT EXISTS map_links JSONB NOT NULL DEFAULT '{}'::jsonb;
