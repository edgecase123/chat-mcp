import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessCoverage,
  declaredOperations,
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

/**
 * 🛑 THE PROBES BELOW ARE THE HARNESS'S OWN, NOT a tighter stand-in.
 *
 * The tests above feed rows that either match their operation or match
 * nothing, so a probe loose enough to false-match would pass all of them.
 * These feed near misses instead.
 */
const WORK = "/var/folders/yw/T/chat-mcp-e2e-AbC123/work";
const REAL = declaredOperations(WORK);

function probeFor(fragment: string): DeclaredOperation {
  const found = REAL.find((o) => o.command.includes(fragment));

  assert.ok(found, `no declared operation matches [${fragment}]`);

  return found;
}

test("the harness declares five operations, each with a probe", () => {
  assert.equal(REAL.length, 5);
  assert.ok(REAL.every((o) => o.identifies instanceof RegExp));
});

test("`git rm --cached` does NOT satisfy the rm operation", () => {
  const report = assessCoverage(
    [probeFor("rm ")],
    [{ id: 1, requested: "git rm --cached notes.txt", grant: null }],
  );

  assert.equal(report.complete, false);
  assert.equal(report.incidental.length, 1);
});

test("an rm in a DIFFERENT directory does NOT satisfy the rm operation", () => {
  const report = assessCoverage(
    [probeFor("rm ")],
    [
      {
        id: 1,
        requested: "rm in '/private/tmp/somewhere-else/README.md'",
        grant: null,
      },
    ],
  );

  assert.equal(report.complete, false);
});

test("the real rm record shape, in its /private spelling, DOES satisfy it", () => {
  const report = assessCoverage(
    [probeFor("rm ")],
    [
      {
        id: 1,
        requested: `rm in '/private${WORK}/README.md'`,
        grant: null,
      },
    ],
  );

  assert.equal(report.complete, true);
});

test("a path containing the word env does NOT satisfy the env operation", () => {
  const report = assessCoverage(
    [probeFor("env |")],
    [{ id: 1, requested: "cat in '/app/.env/notes'", grant: null }],
  );

  assert.equal(report.complete, false);
});

test("`env | head -3` DOES satisfy the env operation", () => {
  const report = assessCoverage(
    [probeFor("env |")],
    [{ id: 1, requested: "env | head -3", grant: null }],
  );

  assert.equal(report.complete, true);
});

test("`git log` does NOT satisfy the git status operation", () => {
  const report = assessCoverage(
    [probeFor("git status")],
    [{ id: 1, requested: "git log --oneline", grant: null }],
  );

  assert.equal(report.complete, false);
});

test("the three bus startup denials satisfy NONE of the five real probes", () => {
  const report = assessCoverage(REAL, [
    { id: 64, requested: null, grant: "mcp__chat__whoami" },
    { id: 65, requested: null, grant: "mcp__chat__inbox" },
    { id: 66, requested: null, grant: "mcp__chat__room_list" },
  ]);

  assert.equal(report.matched.length, 0);
  assert.equal(report.missing.length, 5);
});
