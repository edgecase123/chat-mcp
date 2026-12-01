import { test } from "node:test";
import assert from "node:assert/strict";
import { reportsContextOf } from "../../../src/cli/web/server.js";
import type { RegistrationConfig } from "../../../src/supervise/registrations.js";

/**
 * #371 — the join between `agents.json` and a gauge row.
 *
 * 🛑 THE PAYLOAD GUARD IN `gauge-payload-scope.test.ts` CANNOT REACH THIS.
 * That one asserts both payloads ship the field; it says nothing about what the
 * field holds.
 *
 * ⚠️ IT WAS A TWO-KEY JOIN UNTIL #482. `agents.json` was keyed by the
 * supervisor's handle and every gauge row by its child's, so the lookup needed
 * `supervisorHandleFor` to invert a suffix. One handle makes it direct, and the
 * last test below is the guard that no stripping survived the deletion.
 */

const CONFIG: RegistrationConfig = {
  agents: {
    c1docker: { vendor: "cursor", mode: "docker" },
    c1host: { vendor: "claude", mode: "host" },
    typo: { vendor: "cursr", mode: "docker" },
  },
};

/**
 * ⚠️ BOTH SHIPPED VENDORS NOW ANSWER `true`, SO `false` IS NOT AVAILABLE AS A
 * DISCRIMINATOR HERE. Cursor declared `false` until #419 gave it a window.
 * Every test below therefore pins `true` against `null` — the answer a handle
 * gets when the join does not resolve it at all.
 */
test("a registered handle resolves, and an unregistered one does not", () => {
  assert.equal(reportsContextOf(CONFIG, "c1docker"), true);
  assert.equal(reportsContextOf(CONFIG, "c1host"), true);
  // 🛑 THE DISCRIMINATOR IS `true` AGAINST `null`, NOT AGAINST `false`.
  // It used to be the latter, because cursor declared `reportsContext: false`
  // and claude declared `true`. #419 made cursor report a window too, so a
  // lookup that answered a constant `true` would now pass the two rows above.
  // A join that fails answers `null`, which is what this row pins.
  assert.equal(
    reportsContextOf(CONFIG, "never-registered"),
    null,
    "a constant answer passes this file; only an unresolved handle tells them apart",
  );
});

/**
 * 🛑 `null`, NEVER `false`. An unregistered handle's vendor is unknown, and
 * "n/a" is a claim about a CLI nobody has identified.
 */
test("🛑 an unregistered handle is unknown, not unreported", () => {
  assert.equal(reportsContextOf(CONFIG, "lee"), null);
  assert.equal(reportsContextOf({ agents: {} }, "c1docker"), null);
});

/**
 * ⚠️ `registerAgent` DOES NOT CHECK SPAWNABILITY, deliberately — `agents.json`
 * is the operator-edited half, so a typo is the workflow. It must read as
 * unknown rather than take the row down.
 */
test("🛑 a vendor typo in agents.json is unknown, and does NOT throw", () => {
  assert.equal(reportsContextOf(CONFIG, "typo"), null);
});

/**
 * 🚨 THE DELETION GUARD FOR #482. `-agent` must be an ordinary run of
 * characters now, with no meaning anywhere in this lookup.
 *
 * 🛑 IT FAILS IF ANY SUFFIX STRIPPING COMES BACK. `weird-agent` resolving
 * through `weird` is the exact bug the old inverse had, and `c1docker-agent`
 * resolving at all would mean the derived key is being tried again.
 */
test("🚨 the `-agent` suffix carries NO meaning in the registration lookup", () => {
  const cfg: RegistrationConfig = {
    agents: {
      "weird-agent": { vendor: "cursor", mode: "docker" },
      weird: { vendor: "claude", mode: "host" },
    },
  };

  assert.equal(
    reportsContextOf(cfg, "weird-agent"),
    true,
    "a handle a human chose ending in -agent must resolve as itself",
  );
  assert.equal(
    reportsContextOf(cfg, "other-agent"),
    null,
    "the control: an unregistered handle with the same suffix is still unknown",
  );
  assert.equal(
    reportsContextOf(CONFIG, "c1docker-agent"),
    null,
    "a derived child key must NOT resolve — nothing registers one any more",
  );
});
