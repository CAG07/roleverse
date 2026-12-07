// lib/mcp/tools/record-hidden-exit.ts
// The Game Master's record of the party finding a hidden exit (a secret,
// false or trap door) during play: a search that succeeds, or a passive
// chance under the game system's rules. Saved as a found mark in the
// campaign's explored list (lib/maps/explored.ts), the same mark the player
// makes by selecting a fog patch, so the session map's patch clears and later
// turns list the exit as found instead of hidden (map-rooms.ts hiddenExitLines).
// The matching exit on the far side (Room 13's secret door back to Room 12) is
// marked too. A find the scanned map doesn't show still stands in the story;
// there's just nothing on the map to clear.

import { createClient } from '@/lib/supabase/server';
import { addExploredEntry, foundEntry } from '@/lib/maps/explored';
import { hiddenExitsOf, normKey, parseExits, type HiddenExit } from '@/lib/maps/fog';
import {
  exploredRoomOf,
  findMapRoom,
  getMapPosition,
  listCampaignMaps,
  mapOfPosition,
  type MapRoomRecord,
} from './map-rooms';
import type { MCPContext } from '../types';

export interface RecordHiddenExitInput {
  /** The room the exit is in, on the party's current map; the party's room when left out. */
  room_key?: string;
  /** The wall it is in ("west"), when known. */
  direction?: string;
  /** "secret door", "false door" or "trap door". */
  via: string;
}

export interface RecordHiddenExitOutput {
  recorded: boolean;
  note: string;
}

const NOT_ON_MAP =
  'The find stands in the story; the scanned map shows no matching hidden exit, so there is nothing on it to clear.';

/** The room's hidden exits that match what was found; via must match, direction too when given. */
export function matchingHiddenExits(room: MapRoomRecord, input: Pick<RecordHiddenExitInput, 'direction' | 'via'>): HiddenExit[] {
  const via = input.via.trim().toLowerCase();
  const direction = input.direction?.trim().toLowerCase() || null;
  return hiddenExitsOf(parseExits(room.content)).filter(
    (exit) => exit.via === via && (!direction || exit.direction === direction)
  );
}

export async function executeRecordHiddenExit(
  input: RecordHiddenExitInput,
  context: MCPContext
): Promise<RecordHiddenExitOutput> {
  const position = await getMapPosition(context.campaignId);
  const maps = position ? await listCampaignMaps(context.campaignId) : [];
  const map = mapOfPosition(maps, position);
  const roomKey = input.room_key?.trim() || position?.roomKey;
  if (!position || !map || !roomKey) {
    return { recorded: false, note: `The party isn't on a scanned map. ${NOT_ON_MAP}` };
  }

  const found = await findMapRoom(context.campaignId, map.mapLabel, roomKey, [map]);
  if (!found) return { recorded: false, note: `No Room ${roomKey} on ${map.mapLabel}. ${NOT_ON_MAP}` };

  const exits = matchingHiddenExits(found.room, input);
  if (exits.length === 0) return { recorded: false, note: NOT_ON_MAP };
  if (exits.length > 1) {
    return {
      recorded: false,
      note:
        `Room ${found.room.roomKey} has ${exits.length} hidden exits of that kind ` +
        `(${exits.map((e) => e.direction ?? 'wall not given').join(', ')}); call again with the direction of the one found.`,
    };
  }

  const exit = exits[0];
  const supabase = await createClient();
  const saved = await addExploredEntry(
    supabase,
    context.campaignId,
    foundEntry(exploredRoomOf(found.room), exit)
  );
  // The same exit seen from the room it leads to.
  const far = found.neighbors.find((n) => normKey(n.roomKey) === normKey(exit.to));
  if (far) {
    for (const back of hiddenExitsOf(parseExits(far.content))) {
      if (back.via === exit.via && normKey(back.to) === normKey(found.room.roomKey)) {
        await addExploredEntry(supabase, context.campaignId, foundEntry(exploredRoomOf(far), back));
      }
    }
  }
  return saved
    ? {
        recorded: true,
        note: `Recorded: the party found the ${exit.via} in Room ${found.room.roomKey}. Treat it as known from now on.`,
      }
    : { recorded: false, note: 'The find stands in the story, but it could not be saved to the map this time.' };
}
