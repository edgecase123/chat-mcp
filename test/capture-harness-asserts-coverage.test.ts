import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * 🛑 THE PURE COVERAGE TESTS PASS WHETHER OR NOT THE HARNESS CALLS THEM.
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

test("every declared operation carries a probe that identifies its record", () => {
  const block = SOURCE.slice(
    SOURCE.indexOf("const OPERATIONS = ["),
    SOURCE.indexOf("const db = openDb()"),
  );

  const commands = block.match(/command:/g) ?? [];
  const probes = block.match(/identifies:/g) ?? [];

  assert.ok(commands.length >= 5, `found ${commands.length} declared commands`);
  assert.equal(probes.length, commands.length);
});
