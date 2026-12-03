/**
 * Does a room post address a particular handle?
 *
 * A room post reaches every member, so most of them are not its addressee.
 * `Direct Mentions Only` turns that into a delivery decision, and this is the
 * test it asks (#481).
 */

/** The tag that addresses every member of the room. */
export const HERE_TAG = "#here";

/** Characters a handle may contain that a regex would otherwise read as syntax. */
const RE_SYNTAX = /[.*+?^${}()|[\]\\-]/g;

/**
 * 🛑 THE BOUNDARY IS WHY THIS IS A REGEX AND NOT AN `indexOf`. `#claude10`
 * starts with `#claude1`, and a substring test hands a post to an agent it
 * never named. Three forms were measured on the ticket and `\b` is the only
 * one correct on every row.
 *
 * 🛑 AND THE LEADING `#` IS WHY IT IS NOT A WORD MATCH. A post can discuss
 * `cursor1` while addressing somebody else; the hash is what makes it an
 * address rather than a mention of a name.
 */
function tagPattern(tag: string): RegExp {
  return new RegExp(`#${tag.replace(RE_SYNTAX, "\\$&")}\\b`, "i");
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
