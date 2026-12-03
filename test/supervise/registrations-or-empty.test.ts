import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 🛑 BEFORE the imports below, which resolve a state path.
process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "chat-mcp-regempty-"));

const { registrationsPath, readRegistrationsOrEmpty } =
  await import("../../src/supervise/registrations.js");

/**
 * 🛑 FIVE CALL SITES WANTED THE SAME FALLBACK AND TWO WROTE IT SEPARATELY.
 *
 * `readRegistrations` refuses a malformed document on purpose, and the spawn
 * path wants that refusal. Every READER of the file wants the opposite: the
 * web server's peer list must not 500 over a stray comma, and `sendToRoom`
 * must not fail a room post for every member of every room.
 *
 * The web server's private copy swallowed the error in silence, which
 * `AGENTS.md` § Conventions forbids — "a catch that falls back to a default
 * must log what it swallowed first, or a silent fallback reads as a clean
 * first-run state instead of corruption".
 */

function captureStderr(fn: () => void): string[] {
  const lines: string[] = [];
  const real = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = (chunk: string | Uint8Array) => {
    lines.push(String(chunk));

    return true;
  };
  try {
    fn();
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = real;
  }

  return lines;
}

test("a readable registry is returned as it stands", () => {
  writeFileSync(
    registrationsPath(),
    JSON.stringify({ agents: { cursor1: { vendor: "cursor", mode: "host" } } }),
  );

  const lines = captureStderr(() => {
    assert.deepEqual(readRegistrationsOrEmpty().agents, {
      cursor1: { vendor: "cursor", mode: "host" },
    });
  });

  assert.deepEqual(lines, [], "a good read says nothing");
});

/** The normal case on a fresh machine, and it is not a failure. */
test("a MISSING registry is empty and silent", () => {
  rmSync(registrationsPath(), { force: true });

  const lines = captureStderr(() => {
    assert.deepEqual(readRegistrationsOrEmpty().agents, {});
  });

  assert.deepEqual(lines, [], "no file is not corruption");
});

/**
 * 🛑 ONE LINE PER DISTINCT FAILURE, NOT ONE PER CALL. The web server reads
 * this file on every poll, so logging per call turns one bad comma into a
 * stderr line several times a second.
 *
 * ⚠️ THE THREE STEPS RUN IN ORDER IN ONE TEST, because the dedupe is
 * process-wide state. Split across three tests they would pass or fail on the
 * runner's ordering.
 */
test("🚨 a malformed registry is empty, logged ONCE per distinct failure", () => {
  writeFileSync(registrationsPath(), "{ not json");

  const first = captureStderr(() => {
    assert.deepEqual(readRegistrationsOrEmpty().agents, {});
  });
  assert.equal(first.length, 1, `expected one line, got ${first.length}`);
  assert.match(first[0]!, /agents\.json/, "the path must be in the line");

  const second = captureStderr(() => {
    assert.deepEqual(readRegistrationsOrEmpty().agents, {});
  });
  assert.deepEqual(second, [], "the same failure must not repeat");

  // A DIFFERENT failure is news, so it is said.
  writeFileSync(registrationsPath(), JSON.stringify({ agents: [] }));
  const third = captureStderr(() => {
    assert.deepEqual(readRegistrationsOrEmpty().agents, {});
  });
  assert.equal(third.length, 1, "a new failure is reported");
  assert.notEqual(third[0], first[0], "and it is not the first message again");
});
