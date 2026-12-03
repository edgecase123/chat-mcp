import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  mkdirSync,
  chmodSync,
  existsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { assertHandle, assertProfileName } from "./naming.js";

/**
 * 🛑 UNDER THE TEST RUNNER, THE DEFAULT PATH IS REFUSED. Ruled by lee.
 *
 * `WakeListener.bind()` unlinks a socket it probes as stale, and a live
 * supervisor merely slow to answer looks the same as debris. Two test files
 * resolved this path and left 3582 files in the operator's real `~/.chat-mcp`.
 *
 * `node --test` sets `NODE_TEST_CONTEXT` and nothing else does, so the refusal
 * reaches every test while a real invocation keeps the default. It throws
 * rather than warning, because a warning still leaves the socket unlinked.
 *
 * ⚠️ A CHILD INHERITS THE VARIABLE, so it refuses too. That is correct — a child
 * spawned from a test writes to the live directory exactly as its parent would —
 * but it has no import to come before, which is why the message addresses both.
 */
export function stateDir(): string {
  const override = process.env.CHAT_MCP_HOME;
  if (override && override.length > 0) return override;

  if (process.env.NODE_TEST_CONTEXT !== undefined) {
    throw new Error(
      "CHAT_MCP_HOME is unset under the node test runner, so this would resolve the " +
        "operator's live ~/.chat-mcp — where binding a socket unlinks whatever looks " +
        "stale, silently stopping a running agent.\n" +
        "In a TEST: set process.env.CHAT_MCP_HOME to a temp directory BEFORE importing " +
        "anything that resolves a state path.\n" +
        "In a SPAWNED CHILD, which inherits NODE_TEST_CONTEXT and so lands here with no " +
        "import of its own: pass it through, " +
        "spawn(cmd, { env: { ...process.env, CHAT_MCP_HOME: dir } }).",
    );
  }

  return join(homedir(), ".chat-mcp");
}

export function dbPath(): string {
  return join(stateDir(), "chat.db");
}

/**
 * Where the web server publishes its handshake url, credential included.
 *
 * 🛑 PRIVATE, AND SEPARATE FROM `web-url`. `web-url` is the plain, tokenless
 * url that external readers expect; this one carries the session credential and
 * must go through `writePrivateFileSync`. The server unlinks it on shutdown so
 * a token never outlives the server that minted it.
 *
 * ⚠️ A 0600 FILE HERE IS NOT REACHABLE FROM A SANDBOXED AGENT. The state dir is
 * bind-mounted into no container, and `assertProjectDirOutsideState` refuses any
 * registered mount that overlaps it. Commands and output in
 * `test/cli/web/handshake-file.test.ts`.
 */
export function webHandshakeFile(): string {
  return join(stateDir(), "web-handshake");
}

export function notifyDir(): string {
  return join(stateDir(), "notify");
}

/**
 * 🛑 THE HANDLE BECOMES A FILENAME, SO IT IS VALIDATED. Narrowing the handle
 * pattern reaches only the paths that call the validator, and this one did not.
 * Pinned by `🛑 EVERY path builder that makes a handle into a filename
 * REFUSES an illegal handle`.
 */
export function notifyPathFor(handle: string): string {
  assertHandle(handle);

  return join(notifyDir(), handle);
}

/**
 * Where a supervisor listens for direct delivery.
 *
 * 🛑 Kept SHORT on purpose. A unix domain socket path is capped at ~104 bytes
 * on macOS and ~108 on Linux, and the failure is a truncated bind rather than
 * a clear error. `~/.chat-mcp/sock/<handle>` leaves room for long handles.
 */
export function socketDir(): string {
  return join(stateDir(), "sock");
}

/** 🛑 The handle becomes a filename, so it is validated. See the test. */
export function socketPathFor(handle: string): string {
  assertHandle(handle);

  return join(socketDir(), handle);
}

/**
 * 🛑 0700, AND THE chmod IS NOT REDUNDANT WITH THE mkdir MODE.
 *
 * `mkdir`'s mode is masked by the process umask, and an ALREADY EXISTING
 * directory keeps whatever mode it was created with. Both paths left this at
 * the umask's mercy: 755 under the usual 022, 777 under 000.
 *
 * Connecting to a unix socket needs the write bit, so until now the only
 * thing keeping another local account off a supervisor's socket was the
 * launching shell's umask. That is the environment doing the work, and
 * nothing tested it.
 *
 * 🛑 THE DIRECTORY IS WHAT CLOSES THE RACE, not the socket's own mode.
 * `listen()` creates the socket file at the umask mode and `chmod` can only
 * follow it, so there is a window. A 0700 directory denies traversal for the
 * whole of that window.
 */
export function ensureSocketDir(): string {
  ensureStateDir();
  const dir = socketDir();
  mkdirSync(dir, { recursive: true, mode: SOCKET_DIR_MODE });
  chmodSync(dir, SOCKET_DIR_MODE);

  return dir;
}

/** Owner-only, so no other local account may traverse into the socket dir. */
export const SOCKET_DIR_MODE = 0o700;

/** Owner-only read+write. A unix socket needs the write bit to connect. */
export const SOCKET_MODE = 0o600;

/**
 * Where a supervisor writes the private MCP config for its child.
 *
 * 🛑 NOT the consuming project's `.mcp.json`. That file hardcodes a handle a
 * live session already owns, and `--strict-mcp-config` exists precisely to
 * exclude it. Writing there would also mutate somebody else's repo.
 */
export function mcpConfigDir(): string {
  return join(stateDir(), "mcp");
}

/** 🛑 The handle becomes a filename, so it is validated. See the test. */
export function mcpConfigPathFor(handle: string): string {
  assertHandle(handle);

  return join(mcpConfigDir(), `${handle}.json`);
}

export function ensureMcpConfigDir(): string {
  ensureStateDir();
  const dir = mcpConfigDir();
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

/**
 * Where the command manifests live, one JSON file per handle.
 *
 * 🛑 A SIBLING OF THE STATE DIR, NEVER A CHILD. `dockerRunPlan` mounted
 * `stateDir()` whole and read-write, so a manifest beneath it is one the agent
 * can edit — and the manifest is the authorization surface, so editing it
 * widens the agent's own grant.
 *
 * Deriving it from `stateDir()` also inherits that function's test-runner
 * refusal. A `homedir()` path would bypass it and write to the real tree.
 */
export function manifestDir(): string {
  // 🛑 `resolve` IS LOAD-BEARING. A `CHAT_MCP_HOME` ending in `/` made this
  // `/x/-manifests` — a CHILD of the mount, which is the one thing it must
  // never be. See the parameterised trailing-slash test.
  return `${resolve(stateDir())}-manifests`;
}

/** 🛑 The handle becomes a filename, so it is validated. See the test. */
export function manifestPathFor(handle: string): string {
  assertHandle(handle);

  return join(manifestDir(), `${handle}.json`);
}

/** Not `ensureStateDir` first — this is a sibling, not a child. */
export function ensureManifestDir(): string {
  const dir = manifestDir();
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

/**
 * Where the shared container profiles live, one JSON file per profile name.
 *
 * 🛑 A CHILD OF THE STATE DIR, AND THAT IS WHAT COVERS IT. A project directory
 * that overlaps either of these two is refused by
 * `assertProjectDirOutsideState`'s `stateDir()` branch, so neither owes a
 * branch of its own. Pinned by `test/util/override-dirs.test.ts` — move either
 * one out from under `stateDir()` and that test goes red, which is the signal
 * the explicit `assertDisjoint` call is then owed.
 *
 * ⚠️ UNLIKE `manifestDir()`, WHICH IS A SIBLING ON PURPOSE. The manifest is the
 * authorization surface commands are run from and `stateDir()` used to be
 * bind-mounted read-write. That mount is gone, so a child is safe again.
 */
export function profilesDir(): string {
  return join(stateDir(), "profiles");
}

/** Where the per-handle override files live. Same containment as `profilesDir`. */
export function overridesDir(): string {
  return join(stateDir(), "overrides");
}

/**
 * 🛑 The name becomes a filename, so it is validated — with the PROFILE-name
 * rule, not `assertHandle`. A handle may hold an underscore and a profile name
 * may not, so `assertHandle` would write a file under a name the value check
 * inside a handle file refuses.
 */
export function profilePathFor(name: string): string {
  assertProfileName(name);

  return join(profilesDir(), `${name}.json`);
}

/** 🛑 The handle becomes a filename, so it is validated. See the test. */
export function overridePathFor(handle: string): string {
  assertHandle(handle);

  return join(overridesDir(), `${handle}.json`);
}

/**
 * Where a detached supervisor's own log lives, one file per handle.
 *
 * A child of the state dir, so `assertProjectDirOutsideState`'s `stateDir()`
 * branch already refuses an overlapping project directory. Same containment as
 * `profilesDir`, and unlike `manifestDir`, which is a sibling on purpose.
 */
export function logDir(): string {
  return join(stateDir(), "logs");
}

/** 🛑 The handle becomes a filename a detached start truncates. See the test. */
export function logPathFor(handle: string): string {
  assertHandle(handle);

  return join(logDir(), `${handle}.log`);
}

export function ensureLogDir(): string {
  ensureStateDir();
  const dir = logDir();
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

/**
 * Where a file dropped on the web UI is saved, one directory per drop.
 *
 * A child of the state dir, so `assertProjectDirOutsideState`'s `stateDir()`
 * branch already refuses an overlapping project directory — the same
 * containment `logDir` has.
 *
 * ⚠️ NOTHING PRUNES THESE. One directory per drop, kept forever, and a single
 * upload may be 160x a message body — 10 MB against `MAX_BODY_BYTES`. So the
 * per-request cap bounds the RATE and nothing bounds the total. Filed as a
 * question; the directory-per-drop layout makes "prune by mtime" the cheap fix.
 */
export function uploadsDir(): string {
  return join(stateDir(), "uploads");
}

/**
 * 🛑 THE TOKEN IS WHAT STOPS TWO DROPS OF ONE FILENAME COLLIDING, and it is
 * why the original filename is kept intact instead of suffixed. An agent that
 * is handed the path sees `notes.txt`, not `notes (2).txt`.
 *
 * It also makes retention a directory listing rather than a name parse.
 */
export function newUploadToken(): string {
  return randomBytes(UPLOAD_TOKEN_BYTES).toString("hex");
}

/**
 * 🛑 THE FILENAME COMES FROM THE BROWSER AND IS ATTACKER-CONTROLLED TEXT.
 *
 * It reaches a `join`, so a traversing name would write outside the uploads
 * dir with the server's own privileges. REFUSED, never repaired: a silently
 * rewritten name means the path the composer shows is not the path that was
 * asked for.
 */
export function uploadPathFor(token: string, name: string): string {
  assertUploadToken(token);
  assertUploadName(name);

  const abs = resolve(join(uploadsDir(), token, name));

  // 🛑 THE PREDICATE ABOVE IS A BLOCKLIST; THIS IS THE ALLOWLIST. A blocklist
  // can be outrun by a spelling nobody enumerated, and `stateDir()` holds the
  // api token, `agents.json` and the sockets — so an escape is privilege
  // escalation, not an untidy filename. No name the predicate admits reaches
  // this throw today; the test asserts the PROPERTY, not the branch. Same
  // shape as `assertProjectDirOutsideState`, asked the other way round.
  if (!abs.startsWith(resolve(uploadsDir()) + sep)) {
    throw new Error(`Invalid upload name: ${JSON.stringify(name)}`);
  }

  return abs;
}

export function ensureUploadDir(token: string): string {
  assertUploadToken(token);
  ensureUploadsDir();
  const dir = join(uploadsDir(), token);
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

export function ensureUploadsDir(): string {
  ensureStateDir();
  const dir = uploadsDir();
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

/** 8 bytes of hex. Long enough that two drops in one millisecond cannot meet. */
const UPLOAD_TOKEN_BYTES = 8;

/** Pinned to `newUploadToken`'s output, and a test asserts it round-trips. */
const UPLOAD_TOKEN_RE = new RegExp(`^[0-9a-f]{${UPLOAD_TOKEN_BYTES * 2}}$`);

function assertUploadToken(token: string): void {
  if (!UPLOAD_TOKEN_RE.test(token)) {
    throw new Error(`Invalid upload token: ${JSON.stringify(token)}`);
  }
}

/**
 * 🛑 BOTH SEPARATORS, NOT JUST THE PLATFORM'S. `basename("..\\a.txt")` returns
 * the whole string on POSIX, so a basename-only check passes a name that
 * traverses the moment the path is read anywhere else. A NUL truncates a path
 * in a C API, so it goes in the same class.
 */
const UPLOAD_NAME_SEPARATORS = /[/\\\0]/;

/**
 * 🛑 255 BYTES, NOT 255 CHARACTERS. The limit a filesystem enforces is on the
 * encoded name, so one emoji costs four of it.
 *
 * ⚠️ MEASURED, because it is a 500 otherwise: `writeFileSync` on a 256-byte
 * name throws `ENAMETOOLONG` and 255 writes fine. A name that long is
 * `basename`-equal and carries no separator, so every other rule here passes
 * it straight through to the write.
 */
const UPLOAD_NAME_MAX_BYTES = 255;

function assertUploadName(name: string): void {
  const bad =
    name === "" ||
    name === "." ||
    name === ".." ||
    Buffer.byteLength(name, "utf8") > UPLOAD_NAME_MAX_BYTES ||
    UPLOAD_NAME_SEPARATORS.test(name);

  if (bad) {
    throw new Error(`Invalid upload name: ${JSON.stringify(name)}`);
  }
}

export function adaptersDir(): string {
  return join(stateDir(), "adapters");
}

/**
 * Canonical path for a wake-adapter script. Shared by the installer (which
 * writes it) and the shim's boot check (which tests its presence) so a
 * rename doesn't silently desync the two sides.
 */
export function adapterScriptPath(framework: string, handle: string): string {
  assertHandle(handle);

  return join(adaptersDir(), `${framework}-${handle}.sh`);
}

/** Owner-only, so no other local account may traverse into the state dir. */
export const STATE_DIR_MODE = 0o700;

/** Owner-only read+write, for every file the bus stores under that dir. */
export const STATE_FILE_MODE = 0o600;

/**
 * 🛑 A chmod CAN SUCCEED AND CHANGE NOTHING, so read the mode back.
 *
 * On WSL a `CHAT_MCP_HOME` under `/mnt/c` sits on DrvFs, which carries no
 * POSIX mode unless the mount says `metadata`. `chmodSync` there returns
 * success. Without this read-back the whole fix reports green while every
 * message stays readable.
 *
 * win32 is exempt because modes are not enforceable there at all — its
 * protection is the ACL inherited from the user profile directory.
 */
export function chmodVerified(
  path: string,
  mode: number,
  stat: (p: string) => Stats = statSync,
) {
  chmodSync(path, mode);
  if (process.platform === "win32") return;

  const got = stat(path).mode & 0o777;
  if (got === mode) return;

  throw new Error(
    `chmod on ${path} did not take: asked for ${mode.toString(8)}, got ${got.toString(8)}. ` +
      "A filesystem that ignores modes cannot hold this. Move CHAT_MCP_HOME onto one that can, " +
      "or mount it with POSIX metadata.",
  );
}

/** Write a file nobody else on the host may read. */
export function writePrivateFileSync(
  path: string,
  // A dropped file is bytes, and a utf8 round trip through a string corrupts
  // every byte above 0x7f. `writeFileSync` already takes both.
  data: string | Buffer,
  flag?: string,
) {
  writeFileSync(
    path,
    data,
    flag ? { mode: STATE_FILE_MODE, flag } : { mode: STATE_FILE_MODE },
  );
  // 🛑 The `mode` above applies on CREATE only, and is masked by the umask.
  // Every file that predates this guard needs the explicit chmod.
  chmodSync(path, STATE_FILE_MODE);
}

/**
 * 🛑 THE DIRECTORY MODE IS THE WHOLE FIX. Every per-file mode below is a
 * second layer.
 *
 * It is the only control that reaches files no code path will ever chmod:
 * the SQLite WAL and shm, a stale `chat.db.bak-*`, anything a future feature
 * drops in here. Denying traversal covers them without naming them.
 */
/**
 * 🛑 THE DIRECTORY IS THE CONTROL, WHICH IS WHY THE SCRIPTS MAY STAY 0755.
 *
 * Both framework installers created this with a bare `mkdirSync`, so it was
 * born at the launching shell's umask. Extracted here so the mode has one
 * home instead of one per installer.
 */
export function ensureAdaptersDir(): string {
  ensureStateDir();
  const dir = adaptersDir();
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

export function ensureStateDir(): string {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}

export function ensureNotifyDir(): string {
  ensureStateDir();
  const dir = notifyDir();
  // Migration: pre-0.0.2 releases used ~/.chat-mcp/notify as a single shared
  // file. Per-agent files require it to be a directory. Delete the stale file
  // once so mkdir can succeed.
  if (existsSync(dir) && statSync(dir).isFile()) {
    unlinkSync(dir);
  }
  mkdirSync(dir, { recursive: true, mode: STATE_DIR_MODE });
  chmodVerified(dir, STATE_DIR_MODE);

  return dir;
}
