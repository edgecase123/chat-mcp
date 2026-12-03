import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 🛑 BEFORE any import that resolves a state path.
process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "chat-mcp-uploads-"));

const {
  STATE_DIR_MODE,
  ensureUploadDir,
  ensureUploadsDir,
  newUploadToken,
  stateDir,
  uploadPathFor,
  uploadsDir,
} = await import("../../src/util/paths.js");
const { realContains } = await import("../../src/supervise/containment.js");

/**
 * A child of the state dir, so `assertProjectDirOutsideState`'s `stateDir()`
 * branch already refuses an overlapping project directory — the same
 * containment `logDir` has, and unlike `manifestDir`, a sibling on purpose.
 */
test("🛑 the uploads dir is a CHILD of the state dir, so the existing project-dir guard covers it", () => {
  assert.equal(uploadsDir(), join(stateDir(), "uploads"));
  assert.equal(realContains(stateDir(), ensureUploadsDir()), true);
});

/**
 * ⚠️ IT MUST FOLLOW `CHAT_MCP_HOME`, or a test writes into the operator's real
 * tree. A path built from `homedir()` would bypass `stateDir()`'s refusal.
 */
test("🛑 it follows CHAT_MCP_HOME, so a test cannot reach the real one", () => {
  assert.ok(
    uploadsDir().startsWith(process.env.CHAT_MCP_HOME as string),
    `${uploadsDir()} does not follow CHAT_MCP_HOME`,
  );
});

/**
 * 🛑 THE FILENAME COMES FROM THE BROWSER, SO IT IS ATTACKER-CONTROLLED TEXT.
 *
 * A dropped `File.name` is whatever the page was handed. It reaches a `join`,
 * so a traversing name would write outside the uploads dir with the server's
 * own privileges. REFUSED, never repaired — a silently rewritten name means
 * the path the composer shows is not the path that was asked for.
 */
test("🛑 a traversing filename is refused rather than naming a file outside the uploads dir", () => {
  const t = newUploadToken();

  assert.throws(() => uploadPathFor(t, "../escape.txt"), /Invalid upload name/);
  assert.throws(() => uploadPathFor(t, "a/b.txt"), /Invalid upload name/);
  assert.throws(() => uploadPathFor(t, ".."), /Invalid upload name/);
  assert.throws(() => uploadPathFor(t, "."), /Invalid upload name/);
  assert.throws(() => uploadPathFor(t, ""), /Invalid upload name/);
  assert.throws(() => uploadPathFor(t, "a\0b.txt"), /Invalid upload name/);
});

/**
 * 🛑 A WINDOWS SEPARATOR IS NOT A SEPARATOR ON POSIX, SO `basename()` CANNOT
 * SEE IT. `basename("a\\b.txt")` returns the whole string here, which means a
 * basename-only check passes a name that traverses once the file is read on
 * another platform. The rule is "no separator of either kind", not "basename
 * agrees".
 */
test("🛑 a backslash is refused too, which a POSIX basename check would let through", () => {
  assert.throws(
    () => uploadPathFor(newUploadToken(), "..\\escape.txt"),
    /Invalid upload name/,
  );
});

/**
 * 🛑 THE TOKEN NAMES A DIRECTORY, so it is validated for the same reason the
 * filename is. Nothing but `newUploadToken` may produce one.
 */
test("🛑 a token that did not come from newUploadToken is refused", () => {
  assert.throws(() => uploadPathFor("../..", "a.txt"), /Invalid upload token/);
  assert.throws(() => uploadPathFor("", "a.txt"), /Invalid upload token/);
  assert.throws(() => uploadPathFor("ZZZZ", "a.txt"), /Invalid upload token/);
});

/**
 * 🛑 THE GENERATOR AND THE VALIDATOR MUST NOT DRIFT. A regex tightened without
 * the generator changing refuses every real upload, and the only thing that
 * catches it is asserting the generator's own output round-trips.
 */
test("🛑 newUploadToken's own output satisfies uploadPathFor, in both directions", () => {
  for (let i = 0; i < 20; i += 1) {
    const t = newUploadToken();

    assert.equal(
      uploadPathFor(t, "notes.txt"),
      join(uploadsDir(), t, "notes.txt"),
    );
  }
});

/** Two drops of one filename cannot collide, because the token differs. */
test("the original filename is KEPT, and the token is what makes it unique", () => {
  const a = uploadPathFor(newUploadToken(), "notes.txt");
  const b = uploadPathFor(newUploadToken(), "notes.txt");

  assert.notEqual(a, b);
  assert.equal(a.endsWith("/notes.txt"), true);
  assert.equal(b.endsWith("/notes.txt"), true);
});

/**
 * 🛑 THE PER-DROP DIRECTORY IS CREATED 0700 TOO, not just its parent.
 *
 * `mkdirSync`'s `mode` is masked by the umask, and the per-drop dir is the one
 * that actually holds the bytes. A parent at 0700 with a child at 0755 leaks
 * the file to any local account that already knows the token.
 */
test("🛑 the per-drop dir is 0700, is inside the uploads dir, and refuses a bad token", () => {
  const t = newUploadToken();
  const dir = ensureUploadDir(t);

  assert.equal(dir, join(uploadsDir(), t));
  assert.equal(statSync(dir).mode & 0o777, STATE_DIR_MODE);
  assert.equal(realContains(uploadsDir(), dir), true);
  assert.throws(() => ensureUploadDir("../.."), /Invalid upload token/);
});

/**
 * 🛑 0700, BECAUSE AN UPLOAD IS A FILE THE OPERATOR DRAGGED IN. Same reason
 * the log dir is: another local account must not traverse into it, and the
 * umask is not a guarantee.
 */
test("🛑 the uploads dir is 0700, and the chmod is not left to the umask", () => {
  const dir = ensureUploadsDir();

  assert.equal(statSync(dir).mode & 0o777, STATE_DIR_MODE);
});

/**
 * 🛑 A LONG NAME IS `basename`-EQUAL AND CARRIES NO SEPARATOR, so every other
 * rule here passes it straight to the write, where it is an `ENAMETOOLONG`
 * THROW rather than a refusal.
 *
 * ⚠️ THE CONTROL AT 255 IS WHAT MAKES THE LIMIT A LIMIT. Without it a guard
 * that refused every name would pass the refusal case alone.
 */
test("🛑 a 256-byte name is refused, and 255 is accepted", () => {
  const t = newUploadToken();

  assert.throws(() => uploadPathFor(t, "x".repeat(256)), /Invalid upload name/);
  assert.equal(
    uploadPathFor(t, "x".repeat(255)),
    join(uploadsDir(), t, "x".repeat(255)),
  );
});

/**
 * 🛑 BYTES, NOT CHARACTERS, AND THIS IS THE ONLY TEST THAT SEPARATES THEM.
 * 64 emoji is 64 code points and 256 UTF-8 bytes, so a `name.length` check
 * admits it and the filesystem then refuses it.
 */
test("🛑 the limit counts UTF-8 BYTES — 64 emoji is 256 bytes and is refused", () => {
  const name = "\u{1F600}".repeat(64);

  assert.equal(Buffer.byteLength(name, "utf8"), 256);
  assert.ok(name.length < 256, "the test name is not shorter in code units");
  assert.throws(
    () => uploadPathFor(newUploadToken(), name),
    /Invalid upload name/,
  );
});

/**
 * 🛑 THIS ASSERTS THE PROPERTY, NOT A BRANCH. `uploadPathFor` holds a name
 * blocklist AND a resolved-path allowlist, and no name the blocklist admits
 * reaches the allowlist's throw today. A test driving that throw would be
 * asserting unreachable code; what matters is that NEITHER guard can be
 * loosened without a hostile name escaping, and that is what this measures.
 *
 * ⚠️ IT PRINTS ITS OWN DENOMINATOR. A corpus that silently shrank to one row
 * would otherwise report clean.
 */
test("🛑 every hostile name either THROWS or resolves under the uploads dir", () => {
  const hostile = [
    "../escape.txt",
    "../../../../etc/passwd",
    "..",
    ".",
    "",
    "a/b.txt",
    "..\\escape.txt",
    "a\0b.txt",
    "%2e%2e%2fescape.txt",
    "....//escape.txt",
    "x".repeat(256),
    "\u{1F600}".repeat(64),
    "notes.txt",
  ];
  const root = join(uploadsDir(), "/");
  let checked = 0;

  for (const name of hostile) {
    checked += 1;
    let path: string | null = null;
    try {
      path = uploadPathFor(newUploadToken(), name);
    } catch {
      continue;
    }
    assert.ok(
      path.startsWith(root),
      `${JSON.stringify(name)} resolved to ${path}, outside ${root}`,
    );
  }

  assert.equal(checked, hostile.length);
  assert.equal(hostile.length, 13);
});
