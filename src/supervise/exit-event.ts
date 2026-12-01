import * as dao from "../storage/dao.js";
import type { Db } from "../storage/db.js";
import { announceToRoom } from "../messaging/room-announce.js";

export interface ChildExitEvent {
  /**
   * The one handle this agent holds — the supervisor's, which is also the
   * child's bus row since #482.
   *
   * 🛑 IT WAS TWO FIELDS, `supervisorHandle` and `childHandle`. They always
   * held the same value once the suffix went, which is the second-home defect
   * #482 exists to remove.
   */
  handle: string;
  code: number | null;
  signal: string | null;
}

/**
 * The rooms that must hear about this agent's death, each one once.
 *
 * ⚠️ IT UNIONED TWO HANDLES UNTIL #482, and that was a measurement: on the live
 * bus no `-agent` handle was a member of anything, so announcing to the child's
 * rooms alone reached NOBODY. One handle makes the union a single lookup.
 */
function roomsToTell(db: Db, event: ChildExitEvent): string[] {
  const names = new Set<string>();

  for (const room of dao.myRooms(db, event.handle)) names.add(room.name);

  return [...names].sort();
}

/** `code=243 signal=null`, the one detail an operator starts a diagnosis from. */
function reason(event: ChildExitEvent): string {
  return `code=${String(event.code)} signal=${String(event.signal)}`;
}

/**
 * Say on the bus that this agent's child died, and that its supervisor is going
 * with it.
 *
 * 🛑 AN ABSENCE IS NOT AN EVENT. `clearAgentPid` already makes the handle read
 * offline, which an operator sees as a GAP — indistinguishable from an agent
 * that was never started. lee ruled on 2026-11-16 that the exit is surfaced as
 * a bus event, emitted BEFORE the supervisor exits.
 *
 * ⚠️ `kind: "alert"`. The two INTENTIONAL exits never reach this — a stop and
 * a replace are excluded by the caller — so everything here is an unexpected
 * death that silently un-did somebody's hand-off.
 *
 * ⚠️ NOT REACHED: a peer who only ever DMs this agent and shares no room with
 * it. Rooms are the bus's broadcast; a fan-out to every past correspondent is
 * a different feature.
 *
 * @returns the rooms told, for the caller's log.
 */
export function announceChildExit(db: Db, event: ChildExitEvent): string[] {
  const rooms = roomsToTell(db, event);
  const body =
    `🔴 ${event.handle} exited (${reason(event)}). ` +
    `Its supervisor is going down with it, so it is offline ` +
    `and anything handed to it was not done.`;

  for (const room of rooms)
    announceToRoom(db, {
      room,
      body,
      // 🛑 NOBODY CAUSED THIS, so nobody is skipped. `announceToRoom` omits the
      // ACTOR from the fan-out, and `SYSTEM_HANDLE` is never a member.
      actor: dao.SYSTEM_HANDLE,
      advanceActorRead: false,
      kind: "alert",
    });

  return rooms;
}
