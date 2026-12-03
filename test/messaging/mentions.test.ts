import { test } from "node:test";
import assert from "node:assert/strict";

const { HERE_TAG, addressesHandle } = await import(
  "../../src/messaging/mentions.js"
);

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
