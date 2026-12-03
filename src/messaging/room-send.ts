import * as dao from "../storage/dao.js";
import type { Db } from "../storage/db.js";
import type { MessageKind } from "../storage/dao.js";
import { notifyPeer } from "../notify/bus.js";
import { suppressesRoomWake } from "./mentions.js";
import { readRegistrations } from "../supervise/registrations.js";
import type { AgentRegistration } from "../supervise/registrations.js";
import { assertRoomName } from "../util/naming.js";

export const MAX_BODY_BYTES = 64 * 1024;

/**
 * 🛑 THE BASE CLASS IS THE POINT, not the subclasses. A caller must be able to
 * map CALLER MISTAKES to a 4xx while letting a failed write or a full disk stay
 * a 5xx. Catching `Error` answers 400 for both.
 */
export class RoomSendInputError extends Error {}

export class NotARoomMemberError extends RoomSendInputError {
  constructor(
    readonly room: string,
    readonly handle: string,
  ) {
    super(`${handle} is not a member of ${room}`);
    this.name = "NotARoomMemberError";
  }
}

export class BodyTooLargeError extends RoomSendInputError {
  constructor(readonly bytes: number) {
    super(`Message body exceeds ${MAX_BODY_BYTES}-byte cap`);
    this.name = "BodyTooLargeError";
  }
}

export class InvalidRoomNameError extends RoomSendInputError {
  constructor(
    readonly room: string,
    cause: Error,
  ) {
    super(cause.message);
    this.name = "InvalidRoomNameError";
  }
}

export interface SendToRoomInput {
  from: string;
  room: string;
  body: string;
  kind?: MessageKind;
  /**
   * 🛑 NO DEFAULT, because the three callers genuinely disagree and the wrong
   * one is silent. `room_send` must pass false; the web UI and the TUI pass
   * true. `roomUnread` already excludes a reader's own posts by author, so a
   * sender that also advances skips whatever a sibling posted in between.
   */
  advanceOwnRead: boolean;
}

export interface SendToRoomResult {
  id: number;
  sent_at: number;
  /**
   * Recipients this call wrote a wake for.
   *
   * ⚠️ NO LONGER THE MEMBER COUNT MINUS THE SENDER. `suppressed` carries the
   * rest of that difference, and the two together account for it.
   */
  notified: number;
  /**
   * How many of those recipients the bus believes are ONLINE right now.
   *
   * 🛑 A SECOND FIELD, BECAUSE `notified` IS ALREADY TRUE. Every member it
   * counts really is written to, and an offline one reads the message on its
   * next `room_inbox` — so narrowing `notified` would under-report work this
   * call did. What it cannot answer is whether anyone is there to read it now,
   * and reading it as if it could is how a review request reached a dead agent
   * and was reported as handed off. #229.
   *
   * ⚠️ `notified` minus this is the number of recipients that will not see the
   * message until they next poll. Zero here with `notified` above zero means
   * the send succeeded and nobody is listening.
   */
  online_members: number;
  /**
   * Members this call deliberately did NOT wake, because the post names
   * somebody else and they asked to be woken only by name (#481).
   *
   * 🛑 NOT A FAILURE, AND NOT A SUBSET OF `notified`. The three figures
   * partition the room minus the sender: woken, withheld, and of the woken how
   * many are live. A sender seeing `notified: 0` with this above zero has
   * posted to a room where everybody wanted a name — so adding `#here` or a
   * `#handle` is the fix, not retrying.
   *
   * ⚠️ THE MESSAGE STILL REACHES THEM. It is in the room and unread, so
   * `room_inbox` returns it; only the wake was withheld.
   */
  suppressed: number;
}

/**
 * Which handles a supervisor starts, read ONCE per send.
 *
 * 🛑 ONCE, ABOVE THE MEMBER LOOP. `registrationFor` re-reads `agents.json` on
 * every call, so asking it per member reads the file once per member.
 *
 * 🚨 AND A BROKEN FILE MUST NOT WITHHOLD A WAKE. `readRegistrations` throws on
 * a malformed document, and before this seam existed that reached supervisor
 * commands only. Letting it through here would turn one hand-edited sidecar
 * file into a failed `room_send` for every member of every room, alerts
 * included. Unknown supervision resolves to DELIVER, which is the direction
 * that loses a saved turn rather than a message.
 */
function supervisedHandles(): Record<string, AgentRegistration> {
  try {
    return readRegistrations().agents;
  } catch (e) {
    // Loud enough for an operator to find, because the symptom otherwise is
    // the ABSENCE of suppression and nothing names the cause.
    process.stderr.write(
      `chat-mcp: ignoring agents.json — ${(e as Error).message}\n`,
    );

    return {};
  }
}

/**
 * Post to a room and wake every other member.
 *
 * Does NOT touch `last_seen` — only the MCP tool does that, and it owns the
 * decision about what counts as agent liveness.
 */
export function sendToRoom(db: Db, input: SendToRoomInput): SendToRoomResult {
  const { from, room, body, kind, advanceOwnRead } = input;

  try {
    assertRoomName(room);
  } catch (e) {
    throw new InvalidRoomNameError(room, e as Error);
  }

  const bytes = Buffer.byteLength(body, "utf8");
  if (bytes > MAX_BODY_BYTES) throw new BodyTooLargeError(bytes);
  if (!dao.isRoomMember(db, room, from))
    throw new NotARoomMemberError(room, from);

  const sent = dao.insertMessage(db, { from, to: room, body, kind });
  if (advanceOwnRead) dao.advanceRoomRead(db, room, from, sent.id);

  const registered = supervisedHandles();

  let notified = 0;
  let online_members = 0;
  let suppressed = 0;
  for (const member of dao.roomMembers(db, room)) {
    if (member === from) continue;

    // One lookup, shared by the suppression test and the online count. A room
    // member may have NO row — `room_members.handle` carries no foreign key.
    const agent = dao.getAgent(db, member);

    if (
      suppressesRoomWake({
        body,
        member,
        kind,
        agentKind: agent?.kind ?? null,
        stored: agent?.mentions_only ?? null,
        isSupervised: registered[member] !== undefined,
      })
    ) {
      suppressed += 1;
      continue;
    }

    const unread = dao.totalUnreadFor(db, member);
    notifyPeer(member, {
      id: sent.id,
      to: room,
      from,
      ts: sent.sent_at,
      body,
      kind,
      unread,
    });
    notified += 1;
    // Counted inside the SAME loop, so the three figures can never be taken
    // over different member sets.
    if (agent?.online === true) online_members += 1;
  }

  return {
    id: sent.id,
    sent_at: sent.sent_at,
    notified,
    online_members,
    suppressed,
  };
}
