import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * 🛑 THE COVERAGE TESTS PASS WHETHER OR NOT THE HARNESS CALLS THEM.
 *
 * `capture-refusals.mjs` spawns a real agent CLI and spends money, so no test
 * can drive it. This reads its source instead — the only instrument that can
 * say NO if the row-count verdict comes back.
 */
const SOURCE = readFileSync("scripts/capture-refusals.mjs", "utf8");

test("the exit code comes from coverage, not from a row count", () => {
  assert.match(SOURCE, /process\.exit\(\s*coverage\.complete/);
  assert.doesNotMatch(SOURCE, /process\.exit\([^)]*rows\.length/);
});

test("the probes come from the tested module, not from a second copy", () => {
  assert.match(SOURCE, /declaredOperations\(work\)/);
  assert.doesNotMatch(SOURCE, /identifies:/);
});
