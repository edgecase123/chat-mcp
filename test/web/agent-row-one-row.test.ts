import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  agentRow,
  childOnline,
  supervisedChildHandles,
} from "../../web/assets/logic.js";

/**
 * #374's agent row, and #482's retirement of its one-row rule.
 *
 * 🛑 THE ONE-ROW INVARIANT THIS FILE IS NAMED FOR IS GONE. #374 hid a
 * supervised child from the peers section, because the two rows were keyed by
 * two different handles and nothing on screen said they were one agent. #482
 * made the child share its supervisor's handle, and lee then ruled on
 * 2026-12-01 that a supervised agent gets TWO rows deliberately.
 *
 * ⚠️ THE FILE IS KEPT, NOT DELETED. It still owns the only coverage of
 * `agentRow`, `childOnline` and `supervisedChildHandles`.
 *
 * lee's #374 ruling of 2026-11-21 still stands for the ROW's shape: *"i'd like
 * the dockerized agents to look like other agents like yourselves look in the
 * web ui"*, and of `bound Nm`, *"that looks confusing to a user and i'm not
 * sure of the value in displaying it as it exists now"*.
 */

const LOGIC = readFileSync(
  new URL("../../web/assets/logic.js", import.meta.url),
  "utf8",
);

const APP = readFileSync(
  new URL("../../web/assets/app.js", import.meta.url),
  "utf8",
);

const NOW = 1_700_000_000_000;

const live = (over: Record<string, unknown> = {}) => ({
  handle: "smoke-container",
  boundAt: NOW - 2 * 60 * 60 * 1000,
  child: {
    handle: "smoke-container-agent",
    context_used: 32_673,
    context_total: 200_000,
    fresh: true,
    age_ms: 1000,
  },
  ...over,
});

/**
 * 🛑 THE LABEL IS THE HANDLE A HUMAN WOULD MESSAGE, AND THE STOP TARGET IS NOT.
 * `/api/agents/stop` accepts only the supervisor, so the row carries both —
 * one to read and one to post. Collapsing them to a single field is how a stop
 * comes to answer a tested, honest-looking `ok: false`.
 */
test("the row is labelled with the child handle, and still stops the supervisor", () => {
  const r = agentRow(live());

  assert.equal(r.label, "smoke-container-agent");
  assert.equal(r.handle, "smoke-container");
  assert.equal(r.childHandle, "smoke-container-agent");
});

/**
 * A supervisor binds its socket before the child's first bus touch, so a
 * childless row is normal rather than an error.
 *
 * ⚠️ IT MUST STILL BE LABELLED. Falling back to the supervisor handle is what
 * keeps a just-spawned agent visible instead of rendering a nameless row.
 */
test("a supervisor with no child is labelled with its own handle", () => {
  const r = agentRow(live({ child: null }));

  assert.equal(r.label, "smoke-container");
  assert.equal(r.childHandle, null);
});

/**
 * 🛑 lee RULED THE SOCKET AGE OUT, so the row must not carry it in any form.
 * This is an ABSENCE assert and it cannot fail by accident, which is why the
 * two tests above are its paired positive control — a row object stripped to
 * `{}` would satisfy this one alone.
 */
test("the row carries no socket age, because lee ruled bound Nm out", () => {
  const keys = Object.keys(agentRow(live()));

  assert.deepEqual(
    keys.filter((k) => /bound/i.test(k)),
    [],
    "a bound field is back on the row",
  );
});

test("the child handles of every live supervisor are listed, childless ones skipped", () => {
  assert.deepEqual(
    supervisedChildHandles([
      live(),
      live({ handle: "other", child: { handle: "other-agent" } }),
      live({ handle: "fresh", child: null }),
    ]),
    ["smoke-container-agent", "other-agent"],
  );
});

/**
 * ⚠️ A NON-ARRAY REACHES THIS FROM THE ROUTE, NOT FROM THE INITIAL STATE.
 * `state.agents` starts as `[]`, so the first render is safe. What is not safe
 * is `fetchLiveAgents`, which assigns `data.agents ?? []` — and `??` only
 * substitutes for null and undefined. Any other non-array the route returns
 * lands in state unchanged, and a throw here blanks the whole sidebar rather
 * than one section.
 */
test("an unfetched agents list yields no child handles", () => {
  assert.deepEqual(supervisedChildHandles(null), []);
  assert.deepEqual(supervisedChildHandles(undefined), []);

  // 🛑 THE CASE THE DOCBLOCK ABOVE IS ABOUT, AND IT WAS THE ONE NOT COVERED.
  // `??` already handles the two above, so they never reach here from the
  // route. These two do, and asserting only null and undefined left the
  // docblock's claim untested. Caught by claude1 reviewing PR 497.
  assert.deepEqual(supervisedChildHandles({}), []);
  assert.deepEqual(supervisedChildHandles("x"), []);
  assert.deepEqual(supervisedChildHandles(7), []);
});

/**
 * 🛑 THE FILTER IS RETIRED, NOT RE-FED (#482). lee ruled a supervised agent
 * gets a row in both sections, so hiding the child is the behaviour that is
 * now wrong. The ticket's original proposal was to keep the filter and feed it
 * from a different source; that is superseded.
 *
 * ⚠️ AN ABSENCE ASSERT, so it needs the import below to be its control. A
 * typo'd name would satisfy a source grep on its own.
 */
test("no peers filter survives anywhere in the page", () => {
  assert.doesNotMatch(
    LOGIC,
    /peersMinusSupervised/,
    "the retired filter is still defined in logic.js",
  );
  assert.doesNotMatch(
    APP,
    /peersMinusSupervised/,
    "app.js still imports or calls the retired filter",
  );
});

/**
 * ⚠️ THE CONTROL FOR THE ABSENCE ASSERT ABOVE. It proves both files were read
 * and that a real export name IS found in them, so the two `doesNotMatch`
 * calls cannot be passing on an empty string or a misspelling.
 */
test("the absence assert reads real files holding a real export", () => {
  assert.match(LOGIC, /export function supervisedChildHandles\(/);
  // ⚠️ `childOnline` ONLY, NOT AN ALTERNATION WITH `supervisedChildHandles`.
  // The test below requires that name to be ABSENT from app.js, so accepting
  // either here would let one test's control satisfy itself on the very string
  // the other forbids.
  assert.match(APP, /childOnline\(/);
});

/**
 * 🛑 THE EXPORT OUTLIVES ITS CALLERS ON PURPOSE, AND THIS IS THE TEST THAT
 * SAYS SO. Both production callers went with the filter and the peers
 * section's signature projection. Slice 2b's row discriminator needs exactly
 * this question answered, and re-deriving it there would be a second copy.
 *
 * ⚠️ THIS TEST RETIRES IN THE COMMIT THAT GIVES THE FUNCTION A REAL CALLER.
 * Its assertions are written to BREAK at that moment, so leaving it in place
 * afterwards would read as "still no callers" when that had stopped being
 * true. If slice 2b is abandoned instead, delete the function and this test
 * together — a kept export with no stated reader is how dead code becomes
 * permanent.
 */
test("supervisedChildHandles is still exported, with its reason recorded", () => {
  assert.match(LOGIC, /export function supervisedChildHandles\(/);
  assert.equal(
    LOGIC.match(/supervisedChildHandles\(/g)?.length,
    1,
    "a caller came back inside logic.js — update this test's reason or drop it",
  );

  // 🛑 `app.js` IS THE OTHER HALF, AND COUNTING logic.js ALONE MISSED IT.
  // The export is reachable from the page, so a caller added there would leave
  // the count above at 1 and this test green while its whole premise — that
  // nothing calls the function — had quietly become false.
  assert.doesNotMatch(
    APP,
    /supervisedChildHandles/,
    "app.js calls it now, so it is no longer kept only for slice 2b",
  );
});

/**
 * 🛑 THE ROUTE'S `child.handle` IS LOAD-BEARING AND NOTHING ELSE SAYS SO.
 * `state.agents` is `/api/agents/live`'s body with no mapping, and
 * `paintAgentDots` reads `child.handle` straight off it to find the row whose
 * online dot it repaints. Drop that field as a duplicate of `handle` and the
 * `typeof` guard skips every agent, so the dot silently stops updating —
 * no error and no console warning.
 *
 * ⚠️ `agentRow`'s `childHandle` DOES NOT COVER THIS. `agentsSection` maps
 * through `agentRow`; `paintAgentDots` does not.
 */
test("paintAgentDots reads the child handle the live route actually sends", () => {
  assert.match(
    APP,
    /const child = agent\?\.child\?\.handle;/,
    "paintAgentDots no longer reads child.handle — check the route still sends it",
  );
  assert.match(
    APP,
    /state\.agents = data\.agents \?\? \[\];/,
    "the live payload is mapped now, so this pin no longer proves anything",
  );
});

/**
 * 🛑 A RUNNING SUPERVISOR IS NOT A CONNECTED CHILD. `cursorSpawn` spawns one
 * process per turn, so a Cursor handle is offline between turns while its
 * supervisor stays up. The first cut of this row hardcoded `online: true` and
 * rendered a permanently green dot for exactly that agent.
 */
test("the child's online flag is read from its own peer record", () => {
  const peers = [
    { handle: "claude2", online: true },
    { handle: "smoke-container-agent", online: true },
  ];

  assert.equal(childOnline(peers, "smoke-container-agent"), true);
});

/**
 * ⚠️ THE CONTROL, in both directions. A helper returning `true` for everything
 * satisfies the test above, and one returning `false` for everything satisfies
 * the offline half alone.
 */
test("a child that is registered but not connected reads as offline", () => {
  const peers = [{ handle: "smoke-container-agent", online: false }];

  assert.equal(childOnline(peers, "smoke-container-agent"), false);
});

/**
 * ⚠️ ABSENT READS AS OFFLINE, NEVER AS ONLINE. The fails-open direction here
 * is a green dot for an agent nobody can reach.
 */
test("an unknown or unfetched child reads as offline, never online", () => {
  assert.equal(
    childOnline([{ handle: "claude2", online: true }], "nobody"),
    false,
  );
  assert.equal(childOnline(null, "smoke-container-agent"), false);
  assert.equal(childOnline(undefined, "smoke-container-agent"), false);
  assert.equal(childOnline([{ handle: "claude2", online: true }], null), false);
});
