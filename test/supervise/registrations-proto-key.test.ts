import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "cm-proto-key-"));

const { isSupervisedIn } = await import("../../src/supervise/registrations.js");
const { isHandle } = await import("../../src/util/naming.js");

/**
 * 🛑 `constructor` IS A LEGAL HANDLE AND IT IS A PROTOTYPE KEY.
 *
 * `agents.json` is `JSON.parse`d into an ordinary object, so bracket access
 * walks the prototype chain. `config.agents["constructor"] !== undefined` is
 * TRUE on a file that never mentioned it.
 *
 * ⚠️ THE CONSEQUENCE IS A MISSED WAKE, WHICH IS WHAT #481 EXISTS TO CONTROL.
 * Reading as supervised makes the computed default mentions-only, so an
 * untagged room post would never wake that agent and nothing would say so.
 *
 * ⚠️ CONSTRUCTIBLE, NOT OBSERVED. Nobody has registered that handle.
 */
test("🛑 a handle that is a prototype key does NOT read as supervised", () => {
  const config = {
    agents: { claude1: { vendor: "claude", mode: "host" as const } },
  };

  assert.equal(isSupervisedIn(config, "constructor"), false);
});

/**
 * 🛑 THE POSITIVE CONTROL. A guard that answered `false` for everything would
 * pass the test above on its own, and that direction silently stops every
 * suppression #481 ships.
 */
test("🛑 a handle the file DOES declare still reads as supervised", () => {
  const config = {
    agents: { claude1: { vendor: "claude", mode: "host" as const } },
  };

  assert.equal(isSupervisedIn(config, "claude1"), true);
  assert.equal(isSupervisedIn(config, "never-declared"), false);
});

/**
 * ⚠️ THE FINDING DEPENDS ON THE HANDLE RULE, so the rule is asserted here too.
 * Tighten `HANDLE_RE` to exclude `constructor` and this test goes red, which is
 * the signal the guard above is then belt-and-braces rather than load-bearing.
 */
test("🛑 `constructor` really is accepted by the handle pattern", () => {
  assert.equal(isHandle("constructor"), true);
  assert.equal(
    isHandle("__proto__"),
    false,
    "a leading underscore is already refused, so __proto__ is not reachable",
  );
});
