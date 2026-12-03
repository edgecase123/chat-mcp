import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { menuEntriesFor } from "../../web/assets/logic.js";

/**
 * The row menu's mentions-only toggle — #481 slice 5, option A, ruled by lee
 * at `#mcp` 20410.
 *
 * 🛑 THE ENTRY IS PURE AND THE CHECKMARK IS NOT. `menuEntriesFor` is given
 * `kind` and `label` and nothing else, so it cannot know whether THIS handle
 * is currently mentions-only. The entry declares itself checkable and the
 * renderer supplies the state, which is the same split `setThreshold` uses
 * for the gate value.
 */

const ROOM = menuEntriesFor("room", "#ops");
const PEER = menuEntriesFor("peer", "alice");

function entry(rows: ReturnType<typeof menuEntriesFor>) {
  return rows.find((e) => e.action === "toggleMentionsOnly");
}

test("a peer row can toggle its wake rule from the row menu", () => {
  const e = entry(PEER);

  assert.ok(e, "no mentions-only entry on a peer row");
  assert.equal(e.text, "Wake on mentions only");
});

/**
 * 🛑 THE CONTROL. `mentions_only` is a column on `agents`, one row per handle,
 * so there is no such thing as a room's wake rule. An entry on the room branch
 * would POST a room name as a handle and 400.
 */
test("🛑 a ROOM row has no wake rule, so it has no such entry", () => {
  assert.equal(entry(ROOM), undefined);
});

/**
 * ⚠️ IT MUST NOT END IN AN ELLIPSIS. `logic.test.ts` asserts prefill iff
 * ellipsis, and this entry acts immediately rather than opening the composer.
 */
test("the entry acts immediately — no prefill, no ellipsis, not destructive", () => {
  const e = entry(PEER)!;

  assert.equal(e.prefill, undefined);
  assert.equal(e.text.endsWith("…"), false);
  assert.notEqual(e.destructive, true);
});

/**
 * 🛑 THE FLAG IS WHAT MAKES THE CHECKMARK POSSIBLE. Without it the renderer
 * would have to match on the action string, which puts the entry's identity in
 * two files.
 */
test("🛑 the entry declares itself CHECKABLE, so the renderer knows to mark it", () => {
  assert.equal(entry(PEER)!.checkable, true);
});

/** ⚠️ No other entry is checkable yet, so the renderer's branch has one user. */
test("checkable is confined to the one entry that has a state to show", () => {
  const checkable = [...ROOM, ...PEER].filter((e) => e.checkable === true);

  assert.equal(checkable.length, 1);
  assert.equal(checkable[0].action, "toggleMentionsOnly");
});

const APP_CODE = readFileSync(
  new URL("../../web/assets/app.js", import.meta.url),
  "utf8",
)
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//"))
  .join("\n");

function fnBody(name: string): string {
  const m = APP_CODE.match(
    new RegExp(`\\n(?:async )?function ${name}\\([^)]*\\)[^{]*\\{`),
  );
  assert.ok(m, `no function ${name} in app.js`);
  const start = m.index! + m[0].length;
  let depth = 1;
  let i = start;
  while (depth > 0 && i < APP_CODE.length) {
    if (APP_CODE[i] === "{") depth += 1;
    if (APP_CODE[i] === "}") depth -= 1;
    i += 1;
  }

  return APP_CODE.slice(start, i);
}

/**
 * 🛑 `target`, NEVER `label`. Same trap `setThreshold` carries: `agentRow`
 * documents `label` as falling back to the SUPERVISOR handle when no child has
 * bound, and the two differ by a suffix — so `label` reads as correct and
 * posts a handle the route has no row for.
 *
 * ⚠️ AN ACTION WITH NO HANDLER IS A DEAD BUTTON, NOT AN ERROR. `menuEntry`
 * disables it and logs, so the pure tests above all pass with nothing wired.
 */
test("🛑 the toggle is wired to the row's TARGET handle, not its label", () => {
  const menu = fnBody("itemMenu");

  assert.match(
    menu,
    /toggleMentionsOnly: \(\) => toggleMentionsOnly\(target\)/,
  );
  assert.doesNotMatch(
    menu,
    /toggleMentionsOnly\(label\)/,
    "the toggle posts the row's LABEL, which can be the supervisor handle",
  );
});

/** 🛑 The handler must POST the route slice 5 built, not write the DB twice. */
test("🛑 the handler POSTs /api/mentions-only with the FLIPPED effective value", () => {
  const body = fnBody("toggleMentionsOnly");

  assert.match(body, /\/api\/mentions-only/);
  assert.match(body, /mentions_only/);
});
