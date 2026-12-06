-- Fog-of-war player map: the rooms the party has explored, kept per campaign
-- so the session's map reveals them across sessions. A list of short text
-- keys (lib/maps/explored.ts):
--   room|<file>|<page>|<room key>        the party's trail of rooms, in order
--   found|<file>|<page>|<room key>|<wall>|<exit>  a hidden exit marked found
-- Written by the Game Master's moves and the player's own position changes.
-- Additive; covered by the existing campaigns RLS policies.

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS explored_rooms JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.campaigns.explored_rooms IS
  'Fog-of-war map: the party''s trail of explored rooms and hidden exits marked found (see lib/maps/explored.ts).';
