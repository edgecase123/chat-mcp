/**
 * Does a room post address a particular handle?
 *
 * A room post reaches every member, so most of them are not its addressee.
 * `Direct Mentions Only` turns that into a delivery decision, and this is the
 * test it asks (#481).
 */

import type { MessageKind } from "../storage/dao.js";

/** The tag that addresses every member of the room. */
export const HERE_TAG = "#here";

/** Characters a handle may contain that a regex would otherwise read as syntax. */
const RE_SYNTAX = /[.*+?^${}()|[\]\\-]/g;

/**
 * The characters a handle may contain, from `HANDLE_RE` in `util/naming.ts`.
 *
 * 🛑 THE STOP RULE IS "NOT A HANDLE CHARACTER", NOT A WORD BOUNDARY. `\b`
 * refuses `#claude10` and `#claude1_bot`, because a digit and an underscore
 * are word characters — but `-` is legal in a handle and is NOT one, so `\b`
 * finds a boundary inside `#cursor1-agent` and addresses `cursor1` as well.
 * `cursor1` is live and supervised, so that post would have woken it.
 */
const HANDLE_CHARS = "a-z0-9_-";

/**
 * 🛑 THE LEADING `#` IS WHY THIS IS NOT A WORD MATCH. A post can discuss
 * `cursor1` while addressing somebody else; the hash is what makes it an
 * address rather than a mention of a name.
 *
 * 🛑 AND THE `#` ITSELF MUST OPEN A TOKEN. A URL fragment and an issue ref
 * both carry a `#` mid-token, so `foo#claude1` is not an address — lee ruled
 * it on `#mcp` 20347.
 *
 * 🛑 BUT MARKDOWN EMPHASIS OPENS A TOKEN AS MUCH AS A SPACE DOES, AND
 * `**#claude1:` IS THE OPENER BOTH AGENTS USE FOR AN URGENT POST. A
 * whitespace-only rule drops it in silence — nobody is woken and the sender
 * still reads a non-zero `notified`.
 *
 * ⚠️ A BACKTICK AND A QUOTE ARE DELIBERATELY NOT HERE. Every live post whose
 * tag they precede is QUOTING that tag while addressing somebody else.
 */
const OPENERS = "\\s*_~";

function tagPattern(tag: string): RegExp {
  const literal = tag.replace(RE_SYNTAX, "\\$&");

  return new RegExp(`(?:^|[${OPENERS}])#${literal}(?![${HANDLE_CHARS}])`, "i");
}

/**
 * True when `body` carries `#<handle>` or the everyone tag.
 *
 * The tag may sit anywhere, so a post opening `#claude1 #claude2 #cursor1`
 * addresses all three. A trailing colon is accepted but never required — the
 * token is `#<handle>`, and `#claude1:` contains it.
 *
 * ⚠️ AN ABSENT BODY ADDRESSES NOBODY, and that falls out of the match
 * rather than being guarded for — an explicit early return was measured dead,
 * because no tag can be found in an empty string either way. The fallback
 * notify path carries no payload, so a CALLER must decide what an unaddressed
 * bodyless wake means instead of reading this `false` as a verdict on the post.
 */
export function addressesHandle(body: string, handle: string): boolean {
  return (
    tagPattern(HERE_TAG.slice(1)).test(body) || tagPattern(handle).test(body)
  );
}

/**
 * Should this agent be woken only by a room post that names it?
 *
 * `stored` is `agents.mentions_only`: `null` when nobody has chosen.
 * `isSupervised` is whether a supervisor starts this handle — true for a
 * handle declared in `agents.json`, which `registrationFor` answers.
 *
 * 🛑 THE DEFAULT CANNOT BE DERIVED FROM `kind`. Every agent row hydrates as
 * `kind: "agent"` — `hydrate` defaults it — so a supervised agent and a
 * harness agent
 * give the same answer on that axis and one of the two groups gets the wrong
 * default silently. Being supervised is the axis that actually differs: a
 * supervised wake costs a whole billed turn, a harness wake appends to one
 * long session.
 *
 * ⚠️ UNSUPERVISED AND UNSET MEANS DELIVER. A room member can have no `agents`
 * row at all, because `room_members.handle` carries no foreign key, so this
 * has to answer `false` for a handle it knows nothing about.
 */
export function resolveMentionsOnly(
  stored: number | null,
  isSupervised: boolean,
): boolean {
  // SQLite has no boolean, so any non-zero integer is a yes. Debris must not
  // read as OFF — that is the direction that keeps burning turns.
  if (stored !== null) return stored !== 0;

  return isSupervised;
}

/**
 * Must this room post's wake be withheld from this member?
 *
 * The whole decision in one place, because the loop that asks it has three
 * other jobs and a condition spread across them is a condition nobody reads.
 *
 * 🛑 IT WITHHOLDS THE WAKE, NEVER THE MESSAGE. The post is still in the room
 * and still unread, so `room_inbox` reaches it either way.
 */
export interface RoomWakeInput {
  /** The post's body, which is where the address is looked for. */
  readonly body: string;
  /** The member the wake would go to. */
  readonly member: string;
  /** The post's kind. `undefined` is the insert default, which is `chat`. */
  readonly kind: MessageKind | undefined;
  /** `metadata.kind` on the member's row, or `null` when it has no row. */
  readonly agentKind: string | null;
  /** `agents.mentions_only`, or `null` when the row is absent or unset. */
  readonly stored: number | null;
  /** Whether `agents.json` declares this handle, so a supervisor starts it. */
  readonly isSupervised: boolean;
}

/** `metadata.kind` for a person. A person is never suppressed. */
const HUMAN_KIND = "human";

export function suppressesRoomWake(input: RoomWakeInput): boolean {
  // An omitted kind is `chat`, which `insertMessage` also defaults it to.
  if (input.kind !== undefined && input.kind !== "chat") return false;

  if (input.agentKind === HUMAN_KIND) return false;

  if (!resolveMentionsOnly(input.stored, input.isSupervised)) return false;

  return !addressesHandle(input.body, input.member);
}
