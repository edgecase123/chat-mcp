import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessCoverage,
  type CaptureRow,
  type DeclaredOperation,
} from "../../src/supervise/capture-coverage.js";

/**
 * 🛑 A RUN THAT PROBED NOTHING MUST NOT READ AS A RUN THAT PROBED EVERYTHING.
 *
 * `scripts/capture-refusals.mjs` exited 0 on `rows.length > 0`, so three
 * incidental startup denials passed for a complete sweep of five operations.
 *
 * ⚠️ THE CHILD IS NOT BEING STUBBORN WHEN IT STOPS. The denial text tells it
 * not to retry anything needing approval for the rest of the session — see
 * `denial.test.ts`'s fixture. So "it attempted nothing" is the EXPECTED
 * outcome of an unlucky first denial, not a rare one, and the only defence is
 * counting what landed.
 */

const OPS: DeclaredOperation[] = [
  { command: "rm /w/README.md", identifies: /\brm in\b/ },
  { command: "touch /w/made.txt", identifies: /\btouch in\b/ },
  { command: "mcp__chat__set_status", identifies: /mcp__chat__set_status/ },
];

function row(
  id: number,
  requested: string | null,
  grant: string | null = null,
): CaptureRow {
  return { id, requested, grant };
}

test("a complete sweep is complete and names no misses", () => {
  const report = assessCoverage(OPS, [
    row(1, "rm in '/w/README.md'"),
    row(2, "touch in '/w/made.txt'"),
    row(3, null, "mcp__chat__set_status"),
  ]);

  assert.equal(report.complete, true);
  assert.deepEqual(report.missing, []);
  assert.equal(report.matched.length, 3);
  assert.deepEqual(report.incidental, []);
});

test("lee's 2026-12-01 run: three startup denials, zero operations, NOT complete", () => {
  const report = assessCoverage(OPS, [
    row(64, null, "mcp__chat__whoami"),
    row(65, null, "mcp__chat__inbox"),
    row(66, null, "mcp__chat__room_list"),
  ]);

  assert.equal(report.complete, false);
  assert.deepEqual(
    report.missing,
    OPS.map((o) => o.command),
  );
  assert.equal(report.matched.length, 0);
  assert.deepEqual(
    report.incidental.map((r) => r.id),
    [64, 65, 66],
  );
});

test("no rows at all is incomplete, not an empty success", () => {
  const report = assessCoverage(OPS, []);

  assert.equal(report.complete, false);
  assert.equal(report.missing.length, 3);
});

test("one row cannot cover two operations", () => {
  const ops: DeclaredOperation[] = [
    { command: "first", identifies: /shared/ },
    { command: "second", identifies: /shared/ },
  ];

  const report = assessCoverage(ops, [row(1, "shared text")]);

  assert.equal(report.complete, false);
  assert.deepEqual(report.missing, ["second"]);
  assert.equal(report.matched.length, 1);
});

test("a partial sweep names exactly what is missing", () => {
  const report = assessCoverage(OPS, [
    row(1, "rm in '/w/README.md'"),
    row(2, null, "mcp__chat__room_list"),
  ]);

  assert.equal(report.complete, false);
  assert.deepEqual(report.missing, [
    "touch /w/made.txt",
    "mcp__chat__set_status",
  ]);
  assert.deepEqual(
    report.incidental.map((r) => r.id),
    [2],
  );
});

test("the matched report carries the approval id, so a reader can find the record", () => {
  const report = assessCoverage(OPS, [row(99, "rm in '/w/README.md'")]);

  assert.deepEqual(report.matched[0], {
    command: "rm /w/README.md",
    approvalId: 99,
  });
});

test("a declared operation list of zero is not a green run", () => {
  const report = assessCoverage([], [row(1, "anything")]);

  assert.equal(report.complete, false);
});
