import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { vendorDisplay } = await import("../../web/assets/logic.js");

/**
 * The vendor chip on a Peers row — #482 slice 2b.
 *
 * 🛑 THE LOGIC IS IN `logic.js` BECAUSE `app.js` HAS ZERO EXPORTS and this
 * repo has no jsdom, no happy-dom and no Vitest (#330). Only the wiring lands
 * in `app.js`, and the two source-text tests at the bottom are the only
 * instrument available for a claim about that file.
 */

test("a known vendor labels the row with its own name", () => {
  const shown = vendorDisplay("claude");

  assert.equal(shown.text, "claude");
  assert.equal(shown.known, true);
  assert.ok(
    shown.title.length > 0,
    "a chip with no title says nothing on hover",
  );
});

/**
 * 🛑 THE UNKNOWN CASE IS THE ONE THAT SHIPS TODAY. `detectFramework()` answers
 * only `claude-code`, so every cursor and codex peer with no registration
 * arrives here. Rendering a vendor it guessed would be a confident wrong label.
 */
test("🛑 an unknown vendor is admitted, never guessed", () => {
  for (const absent of [null, undefined, ""]) {
    const shown = vendorDisplay(absent);

    assert.equal(
      shown.text,
      "(unknown)",
      `vendorDisplay(${JSON.stringify(absent)}) invented a vendor`,
    );
    assert.equal(shown.known, false);
  }
});

/**
 * 🛑 THE LITERAL IS FORBIDDEN, NOT COUNTED IN ITS RENDERED OUTPUT. The
 * Registrations table and the Peers chip both name this string, and two
 * literals are free to drift into "(unknown)" and "unknown" on one screen.
 *
 * 🛑 AND IT IS A SOURCE CHECK ON PURPOSE, BECAUSE `registrationRows`' OWN
 * FALLBACK IS UNREACHABLE TODAY. `parseRecord` refuses an empty or absent
 * `vendor`, and `/api/agents` keeps the key on BOTH its branches — the admin
 * one spreads the whole config and the other maps to `{ vendor }`. So driving
 * that `??` from a payload would mean building a payload the server cannot
 * serve, and a test over it would make a dead branch permanent.
 */
test("🛑 the fallback wording has exactly one home in logic.js", () => {
  // 🛑 COMMENTS STRIPPED FIRST, AND THIS ONE IS NOT THEORETICAL. The const's
  // own docblock QUOTES the string, so against the raw file the count is 2 and
  // the guard fails on prose.
  const LOGIC = readFileSync(
    new URL("../../web/assets/logic.js", import.meta.url),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  const literals = LOGIC.match(/"\(unknown\)"/g) ?? [];

  assert.equal(
    literals.length,
    1,
    "a second spelling of the fallback can drift from the first",
  );
  assert.equal(
    vendorDisplay(null).text,
    "(unknown)",
    "the one literal is not the one the chip renders",
  );
});

const APP = readFileSync(
  new URL("../../web/assets/app.js", import.meta.url),
  "utf8",
);

/**
 * `app.js` with BOTH comment forms removed, so prose cannot satisfy a code
 * check. Copied from `gauge-chip-unreported.test.ts` for the reason recorded
 * there.
 */
const CODE = APP.replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//"))
  .join("\n");

/** One named function's body, comments already gone. */
function bodyOf(name: string): string {
  const m = CODE.match(
    new RegExp(`function ${name}\\([^)]*\\)[\\s\\S]*?\\n\\}`),
  );

  assert.notEqual(m, null, `${name}() not found in app.js`);

  // The capture's own non-vacuity control: the regex stops at the first line
  // starting with `}`, so a brace at column 0 truncates the body and every
  // assertion below then runs against the half that was kept.
  const depth = [...m![0]].reduce(
    (d, c) => d + (c === "{" ? 1 : c === "}" ? -1 : 0),
    0,
  );

  assert.equal(depth, 0, `${name}'s capture was truncated mid-body`);

  return m![0];
}

/**
 * 🛑 PR 497's LESSON: ONE HANDLE OWNS A PEERS ROW *AND* AN AGENTS ROW, both
 * built with `kind: "peer"`. So the chip has to reach the row `peersSection`
 * builds, and asserting that `sidebarItem` can render one does not say which
 * caller passes it.
 */
test("🛑 peersSection passes each peer's vendor to its row", () => {
  const body = bodyOf("peersSection");

  assert.match(
    body,
    /vendor:\s*vendorDisplay\(p\.vendor\)/,
    "peersSection builds its rows without a vendor, so the chip never renders",
  );
});

test("sidebarItem renders the vendor chip it is given", () => {
  const body = bodyOf("sidebarItem");

  assert.match(body, /\bvendor\b/, "sidebarItem never reads a vendor");
  assert.match(
    body,
    /vendorChip\(vendor\)/,
    "sidebarItem takes a vendor and renders nothing with it",
  );
});

/**
 * ⚠️ ROOMS SHARE `sidebarItem`. A fallback that rendered for every row would
 * put "(unknown)" beside every room name, so the chip must be absent — not
 * merely empty — when no vendor was passed.
 */
test("⚠️ a room row gets no vendor chip at all", () => {
  const body = bodyOf("roomsSection");

  assert.doesNotMatch(
    body,
    /vendor/,
    "roomsSection passes a vendor, so every room name carries a vendor chip",
  );
});
