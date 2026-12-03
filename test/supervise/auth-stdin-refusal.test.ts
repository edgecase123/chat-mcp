import { test } from "node:test";
import assert from "node:assert/strict";
import { authSecretStdinRefusal } from "../../src/supervise/authSecretStdin.js";

const USAGE = "`pbpaste | chat-mcp auth set-gh-token`";

/**
 * 🛑 A PASTED TOKEN ON ARGV IS READABLE VIA `ps` FOR THE LIFE OF THE PROCESS.
 * #485: this refusal lived inline in the commander action with no test, so
 * deleting it left the suite green. The extracted seam returns the error
 * line (never a secret) so the assertion reaches the live string.
 */
test("a token in argv is refused and the message names ps", () => {
  const refusal = authSecretStdinRefusal("ghp-ON-ARGV", false, USAGE);

  assert.notEqual(refusal, null);
  assert.match(refusal!, /readable via `ps`/);
  assert.match(refusal!, /Pipe it instead/);
  assert.match(refusal!, /set-gh-token/);
});

/**
 * An interactive TTY would block on an empty prompt with nothing on screen
 * saying it is waiting. Refuse up front and print the pipe form.
 */
test("a TTY is refused and the message prints the pipe form", () => {
  const refusal = authSecretStdinRefusal(undefined, true, USAGE);

  assert.notEqual(refusal, null);
  assert.match(refusal!, /reads the token on stdin/);
  assert.match(refusal!, /pbpaste \| chat-mcp auth set-gh-token/);
});

/**
 * 🛑 NEITHER REFUSAL PATH RETURNS A VALUE THAT MEANS PROCEED. `null` is the
 * only proceed signal; both refusal arms must return a string. A regression
 * that swapped the arms to `return null` would pass the message matches
 * above if those tests were deleted — this pins the return shape.
 */
test("neither refusal path returns null (proceed)", () => {
  assert.equal(typeof authSecretStdinRefusal("x", false, USAGE), "string");
  assert.equal(typeof authSecretStdinRefusal(undefined, true, USAGE), "string");
});

test("no argv token and a non-TTY may proceed", () => {
  assert.equal(authSecretStdinRefusal(undefined, false, USAGE), null);
  assert.equal(authSecretStdinRefusal("", false, USAGE), null);
});

/**
 * 🛑 ARGV REFUSAL WINS OVER TTY. A token on argv is the security hazard; the
 * TTY message would otherwise hide that the credential already leaked into
 * the process image.
 */
test("an argv token is refused even when stdin is a TTY", () => {
  const refusal = authSecretStdinRefusal("ghp-ON-ARGV", true, USAGE);

  assert.notEqual(refusal, null);
  assert.match(refusal!, /readable via `ps`/);
  assert.doesNotMatch(refusal!, /reads the token on stdin/);
});
