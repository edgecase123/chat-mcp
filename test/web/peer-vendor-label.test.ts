import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const { vendorDisplay, agentRow } = await import("../../web/assets/logic.js");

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
test("🛑 the fallback wording has exactly one home across web/assets", () => {
  // 🛑 EVERY `web/assets/*.js`, NOT JUST `logic.js`. BOTH panels that render
  // this string render from `app.js`, so a logic.js-only read could not fail
  // for the drift this guard exists to catch. claude1's 🟡 on PR 503.
  //
  // 🛑 COMMENTS STRIPPED FIRST, AND THAT IS NOT THEORETICAL. The const's own
  // docblock QUOTES the string, so against the raw files the count is 2 and
  // the guard fails on prose.
  const dir = new URL("../../web/assets/", import.meta.url);
  const sources = readdirSync(dir)
    .filter((f) => f.endsWith(".js"))
    .sort();

  assert.ok(
    sources.includes("logic.js") && sources.includes("app.js"),
    `the glob found ${sources.length} files and missed one of the two that matter: ${sources.join(", ")}`,
  );

  const literals = sources.flatMap(
    (file) =>
      readFileSync(new URL(file, dir), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("//"))
        .join("\n")
        .match(/"\(unknown\)"/g)
        ?.map(() => file) ?? [],
  );

  assert.deepEqual(
    literals,
    ["logic.js"],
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
 * 🛑 THE SAME AGENT OWNS TWO ROWS, AND THIS IS THE TEST WHOSE ABSENCE LET A 🔴
 * THROUGH. `peersSection` renders every peer INCLUDING supervised children,
 * and `agentsSection` renders those children again. A chip on one row shape
 * and not the other is the divergence lee's 2026-11-21 ruling forbids:
 * *"i'd like the dockerized agents to look like other agents like yourselves
 * look in the web ui"*.
 *
 * Raised by claude1 reviewing PR 503. The peers test alone passed throughout.
 */
test("🛑 agentsSection labels its row too, so one agent is not named twice over", () => {
  const body = bodyOf("agentsSection");

  assert.match(
    body,
    /vendor:\s*vendorDisplay\(a\.vendor\)/,
    "the Agents row gets no vendor, so a supervised agent is labelled in Peers and blank here",
  );
});

test("agentRow carries the child's vendor onto the row object", () => {
  const shown = agentRow({
    handle: "sup",
    child: { handle: "sup", vendor: "cursor" },
  });

  assert.equal(
    shown.vendor,
    "cursor",
    "agentRow drops the vendor, so app.js has nothing to pass",
  );
});

/**
 * ⚠️ A CHILDLESS SUPERVISOR HAS NO DETECTED VENDOR, because the detected half
 * lives on the child's own agent row. `null` is the honest answer and the
 * row renders no chip at all.
 */
test("⚠️ agentRow reports null for a supervisor with no child", () => {
  assert.equal(agentRow({ handle: "sup", child: null }).vendor, null);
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
