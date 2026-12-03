/**
 * Decide whether `auth` may read a credential from stdin.
 *
 * 🛑 EXTRACTED SO A TEST CAN REACH THE REFUSAL (#485). Inline in the
 * commander action, deleting either guard left every test green while a
 * pasted token sat in `ps` output for the life of the process.
 *
 * Takes the optional argv token, whether stdin is a TTY, and the pipe-form
 * usage string the operator should run instead. Returns the error line to
 * print (then exit 1) when the read must not proceed; `null` when stdin may
 * be read. A refusal never yields a secret — there is no success value beyond
 * "proceed".
 */
export function authSecretStdinRefusal(
  token: string | undefined,
  isTty: boolean,
  usage: string,
): string | null {
  if (token) {
    return `Error: refusing a token in argv — it is readable via \`ps\`. Pipe it instead: ${usage}`;
  }

  // Without this an interactive run blocks on an empty terminal with no
  // indication that it is waiting for anything.
  if (isTty) {
    return `Error: this reads the token on stdin, e.g. ${usage}`;
  }

  return null;
}
