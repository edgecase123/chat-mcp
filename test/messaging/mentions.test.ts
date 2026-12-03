import { test } from "node:test";
import assert from "node:assert/strict";

const { HERE_TAG, addressesHandle } =
  await import("../../src/messaging/mentions.js");

/**
 * #481 — a room post wakes every member, so a supervised agent spends a billed
 * turn on posts that named somebody else.
 *
 * 🛑 THE WORD BOUNDARY IS THE WHOLE TEST. `#claude1(\s|$)` misses `#claude1:`
 * and a bare `indexOf` matches `#claude10`, so only one of the three candidate
 * forms is correct on every row of the table on the ticket.
 */

test("a tag with no colon addresses the handle", () => {
  assert.equal(addressesHandle("#claude1 please look", "claude1"), true);
});

test("a trailing colon still addresses the handle", () => {
  assert.equal(addressesHandle("#claude1: please look", "claude1"), true);
});

test("a trailing comma still addresses the handle", () => {
  assert.equal(addressesHandle("say #claude1, please", "claude1"), true);
});

test("a bare tag and nothing else addresses the handle", () => {
  assert.equal(addressesHandle("#claude1", "claude1"), true);
});

test("the tag is found anywhere, not only at the start", () => {
  assert.equal(addressesHandle("x #claude1", "claude1"), true);
});

test("a tag inside a list of tags reaches every name in it", () => {
  const body = "#claude1 #claude2 #cursor1 please look";

  for (const h of ["claude1", "claude2", "cursor1"]) {
    assert.equal(addressesHandle(body, h), true, h);
  }
});

/**
 * 🛑 THE TWO FALSE POSITIVES A BARE SUBSTRING WOULD LET THROUGH. Both are the
 * reason the matcher cannot be an `indexOf`.
 */
test("a longer handle that starts with this one does NOT address it", () => {
  assert.equal(addressesHandle("#claude10", "claude1"), false);
  assert.equal(addressesHandle("#claude11 only", "claude1"), false);
});

/**
 * 🛑 THE `#` IS WHAT SEPARATES A MENTION FROM A PASSING REFERENCE. Two sampled
 * posts on the ticket contain the word `cursor1` while addressing somebody
 * else.
 */
test("the handle without its hash does NOT address it", () => {
  assert.equal(addressesHandle("cursor1 is slow today", "cursor1"), false);
});

test("the everyone tag addresses every handle", () => {
  assert.equal(addressesHandle("#here: standup in 5", "claude1"), true);
  assert.equal(addressesHandle("something #here", "cursor1-agent"), true);
});

test("the everyone tag is spelled #here", () => {
  assert.equal(HERE_TAG, "#here");
});

/**
 * A handle may carry the characters a regex would otherwise read as syntax.
 * `cursor1-agent` is a live handle on this bus and `-` is one of them.
 */
test("a handle containing a dash is matched literally", () => {
  assert.equal(addressesHandle("#cursor1-agent go", "cursor1-agent"), true);
  assert.equal(addressesHandle("#cursor1 go", "cursor1-agent"), false);
});

/**
 * 🛑 A WORD BOUNDARY IS NOT ENOUGH, AND THIS IS THE CASE IT MISSES. `-` is
 * legal in a handle and is NOT a word character, so `\b` finds a boundary
 * inside `#cursor1-agent` and hands that post to `cursor1` as well.
 *
 * It is not hypothetical: `cursor1` is live and supervised, so its default is
 * ON, and lee posted the literal string `#cursor1-agent` on this bus.
 *
 * ⚠️ THE ORIGINAL TEST CHECKED ONE DIRECTION ONLY — the long handle against
 * the short tag. The leak is the other way round. claude2 found it.
 */
test("a shorter handle is NOT addressed by a longer one that extends it with a dash", () => {
  assert.equal(addressesHandle("#cursor1-agent go", "cursor1"), false);
  assert.equal(addressesHandle("#claude1-bot", "claude1"), false);
});

/**
 * `_` is legal in a handle too. It happens to be a word character, so `\b`
 * already refused it — pinned so the fix for `-` cannot regress it.
 */
test("an underscore extension does not address the shorter handle either", () => {
  assert.equal(addressesHandle("#claude1_bot", "claude1"), false);
});

/**
 * The stop characters are the ones a handle may NOT contain, so punctuation
 * that could never continue a handle still addresses it.
 */
test("punctuation that cannot be part of a handle still addresses it", () => {
  assert.equal(addressesHandle("#claude1.", "claude1"), true);
  assert.equal(addressesHandle("#claude1/x", "claude1"), true);
});

/**
 * 🛑 A WAKE WITH NO BODY MUST NOT BE SUPPRESSED BY ACCIDENT. The fallback
 * notify path carries no payload, so a matcher that answers `false` on an
 * absent body would silently drop it. The CALLER decides; this says `false`
 * and the caller must not treat the two cases alike.
 */
test("an empty body addresses nobody", () => {
  assert.equal(addressesHandle("", "claude1"), false);
  assert.equal(addressesHandle("   ", "claude1"), false);
});

test("the match ignores case on the handle", () => {
  assert.equal(addressesHandle("#Claude1 look", "claude1"), true);
  assert.equal(addressesHandle("#HERE look", "claude1"), true);
});

// ---------------------------------------------------------------------------
// resolveMentionsOnly — the stored choice, or the default when there is none
// ---------------------------------------------------------------------------

const { resolveMentionsOnly } = await import("../../src/messaging/mentions.js");

/**
 * 🛑 THE DEFAULT CANNOT COME FROM `kind`. Every agent row hydrates as
 * `kind: "agent"`, because `hydrate` defaults it, so supervised and harness
 * agents are
 * indistinguishable on that axis and one group would silently get the wrong
 * answer. claude2 measured it and blocked the first cut of this.
 *
 * The caller supplies `isSupervised` instead, from the registry.
 */

test("an explicit choice wins over the default, both ways", () => {
  assert.equal(resolveMentionsOnly(1, false), true);
  assert.equal(resolveMentionsOnly(0, true), false);
});

test("unset falls back to the default, which is ON for a supervised agent", () => {
  assert.equal(resolveMentionsOnly(null, true), true);
});

test("unset falls back to OFF for an agent nobody supervises", () => {
  assert.equal(resolveMentionsOnly(null, false), false);
});

/**
 * ⚠️ A ROOM MEMBER WITH NO `agents` ROW IS NOT HYPOTHETICAL. `room_members`
 * carries no foreign key on `handle`, and `lee-approvals` sits in `#mcp` and
 * `#gate` with no row at all. Such a member reads as unset AND unsupervised,
 * so it keeps being delivered to — the safe direction.
 */
test("a member with no row at all is delivered to", () => {
  assert.equal(resolveMentionsOnly(null, false), false);
});

/**
 * SQLite has no boolean, so any non-zero integer is a yes. Pinned so debris
 * cannot read as OFF, which would be the direction that keeps burning turns.
 */
test("any non-zero stored value is a yes", () => {
  assert.equal(resolveMentionsOnly(2, false), true);
  assert.equal(resolveMentionsOnly(-1, false), true);
});

/**
 * 🛑 A TAG MUST BE PRECEDED BY WHITESPACE OR START THE BODY. lee ruled it on
 * `#mcp` 20347: *"`foo#claude1` could mean something else entirely."*
 *
 * A URL fragment and an issue ref both carry a `#` mid-token, so without this
 * the matcher reads either as an address.
 */
test("a tag glued to a preceding word addresses nobody", () => {
  assert.equal(addressesHandle("foo#claude1", "claude1"), false);
  assert.equal(addressesHandle("http://x/y#claude1", "claude1"), false);
  assert.equal(addressesHandle("see#here", "claude1"), false);
});

test("a tag at the very start still addresses the handle", () => {
  assert.equal(addressesHandle("#claude1 go", "claude1"), true);
});

test("a tag after a newline or a tab still addresses the handle", () => {
  assert.equal(addressesHandle("line one\n#claude1 go", "claude1"), true);
  assert.equal(addressesHandle("x\t#claude1", "claude1"), true);
});

/**
 * ⚠️ TWO TAGS WITH NO SPACE BETWEEN THEM. The second is preceded by a handle
 * character, so only the first addresses anybody. Pinned because the run form
 * `#a #b #c` is the supported one and this is what distinguishes them.
 */
test("a tag glued to the previous tag addresses only the first", () => {
  assert.equal(addressesHandle("#claude1#claude2", "claude1"), true);
  assert.equal(addressesHandle("#claude1#claude2", "claude2"), false);
});

/**
 * 🛑 MARKDOWN EMPHASIS OPENS A TOKEN TOO, AND `**#claude1:` IS THE OPENER BOTH
 * AGENTS USE FOR AN URGENT POST. A whitespace-only rule drops it silently: the
 * addressee is never woken and the sender still reads `notified: 3`.
 *
 * Measured over the 7525 room messages on this bus. A tag preceded by `*` is a
 * real address in every one of the 22 cases a whitespace-only rule loses.
 * claude2 found it on the shipped module.
 */
test("markdown emphasis before a tag still addresses the handle", () => {
  assert.equal(addressesHandle("**#claude1: go", "claude1"), true);
  assert.equal(
    addressesHandle("🛑 **#claude1: KILL YOUR GATE", "claude1"),
    true,
  );
  assert.equal(addressesHandle("*#claude1* go", "claude1"), true);
  assert.equal(addressesHandle("~~#claude1~~ go", "claude1"), true);
  assert.equal(addressesHandle("_#claude1 go_", "claude1"), true);
});

/**
 * ⚠️ ONE MARKDOWN FORM CANNOT BE HONOURED AND IT IS NOT A BUG. `_claude1__`
 * — an underscore-wrapped tag — is indistinguishable from the legal handle
 * `claude1_`, because `_` is in `HANDLE_RE`'s alphabet.
 *
 * The miss is the safe direction: a post is not delivered to `claude1`, rather
 * than `claude1` being woken by a post naming `claude1_`. Pinned so nobody
 * "fixes" it by dropping `_` from the stop set, which is what would create the
 * false wake.
 *
 * It is also hypothetical: 0 of the 7525 live room messages precede a tag
 * with `_`.
 */
test("an underscore-wrapped tag reads as a longer handle, and that is kept", () => {
  assert.equal(addressesHandle("_#claude1_ go", "claude1"), false);
  assert.equal(addressesHandle("_#claude1_ go", "claude1_"), true);
});

/**
 * 🛑 AND THE PREFIXES THAT MUST STAY OUT. Every live case preceded by a
 * backtick or a quote is somebody QUOTING a tag while addressing a third
 * party — "`#here` is the one reserved word", "\"#here is reserved\" was
 * pushed". 17 such pairs exist and all 17 should be dropped.
 */
test("a quoted or code-fenced tag addresses nobody", () => {
  assert.equal(
    addressesHandle("`#here` is the one reserved word", "claude1"),
    false,
  );
  assert.equal(
    addressesHandle('"#here is reserved" was pushed', "claude1"),
    false,
  );
  assert.equal(
    addressesHandle("the rule is `#claude1:` today", "claude1"),
    false,
  );
});
