import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 🛑 SET BEFORE THE IMPORTS BELOW. The seam reads `agents.json` and
 * `notifyPeer` writes under `stateDir()`, so a static import would read AND
 * write the operator's live `~/.chat-mcp`.
 */
const HOME = mkdtempSync(join(tmpdir(), "chat-mcp-mentionsonly-"));
process.env.CHAT_MCP_HOME = HOME;

const { DatabaseSync } = await import("node:sqlite");
const { migrate } = await import("../../src/storage/db.js");
const dao = await import("../../src/storage/dao.js");
const { sendToRoom } = await import("../../src/messaging/room-send.js");
const { notifyDir, notifyPathFor } = await import("../../src/util/paths.js");
const { registrationsPath } =
  await import("../../src/supervise/registrations.js");

/**
 * 🛑 THE FEATURE HAS NO LIVE SUBJECT ON THE REAL BUS. `cursor1` is in no room
 * — zero `room_members` rows for any cursor handle — so a green run against
 * the operator's own database proves nothing about suppression. Every case
 * here constructs its supervised member in a `:memory:` database and writes
 * its own `agents.json`. claude2 found that gap; do not quote a live run.
 */

const ROOM = "#gate";

/** Whether a supervisor starts this handle, which is what `agents.json` says. */
type Supervised = "supervised" | "harness";

interface Member {
  readonly handle: string;
  readonly supervised: Supervised;
  /** `agents.mentions_only`: null is unset and the default decides. */
  readonly stored?: number | null;
  /** `metadata.kind`. `"human"` is the one value that is never suppressed. */
  readonly agentKind?: string;
  /** `true` builds NO `agents` row at all, which a room member may lack. */
  readonly rowless?: boolean;
}

/**
 * Build the room, its `agents` rows and the registry file together.
 *
 * 🛑 THE REGISTRY IS A FILE, NOT A COLUMN, so a fixture that sets only the
 * database builds a member the seam reads as unsupervised. Writing both from
 * one list is what stops the two halves drifting.
 */
function roomWith(members: readonly Member[]) {
  const db = new DatabaseSync(":memory:");
  migrate(db);

  const registry: Record<string, { vendor: string; mode: string }> = {};

  for (const m of members) {
    if (!m.rowless) {
      dao.upsertAgent(db, {
        handle: m.handle,
        pid: process.pid,
        session_id: m.handle,
        display_name: m.handle,
        metadata: m.agentKind === undefined ? {} : { kind: m.agentKind },
      });
      if (m.stored !== undefined)
        assert.ok(
          dao.setAgentMentionsOnly(db, m.handle, m.stored),
          `fixture ${m.handle}: setAgentMentionsOnly found no row`,
        );
      assert.equal(
        dao.getAgent(db, m.handle)?.mentions_only,
        m.stored ?? null,
        `fixture ${m.handle}: mentions_only did not stick`,
      );
    }

    dao.joinRoom(db, ROOM, m.handle);

    if (m.supervised === "supervised")
      registry[m.handle] = { vendor: "cursor", mode: "host" };
  }

  mkdirSync(HOME, { recursive: true });
  writeFileSync(registrationsPath(), JSON.stringify({ agents: registry }));

  /**
   * 🛑 THE NOTIFY DIR IS SHARED BY EVERY TEST IN THIS FILE, and `woke()` only
   * asks whether the file EXISTS. A wake written by an earlier case reads as
   * this case's wake, which greens a suppression that did not happen — it
   * greened two of these on the first run.
   */
  rmSync(notifyDir(), { recursive: true, force: true });
  for (const m of members)
    assert.equal(woke(m.handle), false, `fixture ${m.handle}: stale wake file`);

  return db;
}

type Db = InstanceType<typeof DatabaseSync>;

function send(
  db: Db,
  body: string,
  kind?: "chat" | "dispatch" | "alert",
  from = "gate",
) {
  return sendToRoom(db, { room: ROOM, from, body, kind, advanceOwnRead: true });
}

/** The wake itself, which is the thing suppression actually withholds. */
const woke = (handle: string) => existsSync(notifyPathFor(handle));

const SUPERVISED_PAIR: readonly Member[] = [
  { handle: "gate", supervised: "harness" },
  { handle: "cursor1", supervised: "supervised" },
];

// ───────────────────────── the default, both directions ─────────────────────

test("a supervised member is NOT woken by a post that does not name it", () => {
  const db = roomWith(SUPERVISED_PAIR);

  const r = send(db, "anyone seen the gate go green?");

  assert.equal(woke("cursor1"), false, "the notify file must not be written");
  assert.equal(r.notified, 0, "nobody was woken");
  assert.equal(r.suppressed, 1);
  db.close();
});

/**
 * 🛑 THE POSITIVE CONTROL, AND IT IS THE HALF THAT CAN FAIL SILENTLY. A seam
 * that suppressed everything would pass the test above on its own.
 */
test("a supervised member IS woken by a post that names it", () => {
  const db = roomWith(SUPERVISED_PAIR);

  const r = send(db, "#cursor1 the gate is green");

  assert.equal(woke("cursor1"), true);
  assert.equal(r.notified, 1);
  assert.equal(r.suppressed, 0);
  db.close();
});

test("#here wakes a supervised member that mentions_only would have skipped", () => {
  const db = roomWith(SUPERVISED_PAIR);

  const r = send(db, "#here standing down for the night");

  assert.equal(woke("cursor1"), true);
  assert.equal(r.notified, 1);
  db.close();
});

/**
 * 🛑 THE DEFAULT IS COMPUTED FROM BEING SUPERVISED, NOT FROM `kind`. Every
 * agent row hydrates as `kind: "agent"`, so a harness agent and a supervised
 * one are indistinguishable on that axis.
 */
test("a harness member with the flag unset is woken by a post naming nobody", () => {
  const db = roomWith([
    { handle: "gate", supervised: "harness" },
    { handle: "claude1", supervised: "harness" },
  ]);

  const r = send(db, "no addressee here");

  assert.equal(woke("claude1"), true);
  assert.equal(r.notified, 1);
  assert.equal(r.suppressed, 0);
  db.close();
});

// ───────────────────────── the stored flag overrides ────────────────────────

test("a harness member that opted IN is not woken by a post naming nobody", () => {
  const db = roomWith([
    { handle: "gate", supervised: "harness" },
    { handle: "claude1", supervised: "harness", stored: 1 },
  ]);

  const r = send(db, "no addressee here");

  assert.equal(woke("claude1"), false);
  assert.equal(r.suppressed, 1);
  db.close();
});

test("a supervised member that opted OUT is woken by a post naming nobody", () => {
  const db = roomWith([
    { handle: "gate", supervised: "harness" },
    { handle: "cursor1", supervised: "supervised", stored: 0 },
  ]);

  const r = send(db, "no addressee here");

  assert.equal(woke("cursor1"), true, "0 is a choice, not an unset");
  assert.equal(r.notified, 1);
  db.close();
});

// ───────────────────────── the two members that must never be skipped ───────

/**
 * 🛑 A ROOM MEMBER CAN HAVE NO `agents` ROW. `room_members.handle` carries no
 * foreign key, and `lee-approvals` sits in two rooms with no row — so the
 * lookup returns null inside the loop and must resolve to DELIVER.
 */
test("a member with no agents row at all is still woken", () => {
  const db = roomWith([
    { handle: "gate", supervised: "harness" },
    { handle: "lee-approvals", supervised: "harness", rowless: true },
  ]);

  const r = send(db, "no addressee here");

  assert.equal(woke("lee-approvals"), true);
  assert.equal(r.notified, 1);
  db.close();
});

/** A human reads a room by being woken, and never pays for a turn. */
test("🚨 a HUMAN is woken even with the flag explicitly set on", () => {
  const db = roomWith([
    { handle: "gate", supervised: "harness" },
    {
      handle: "leejenkins",
      supervised: "supervised",
      stored: 1,
      agentKind: "human",
    },
  ]);

  const r = send(db, "no addressee here");

  assert.equal(woke("leejenkins"), true);
  assert.equal(r.notified, 1);
  assert.equal(r.suppressed, 0);
  db.close();
});

// ───────────────────────── only a chat post may be suppressed ───────────────

test("an ALERT naming nobody still wakes a mentions-only member", () => {
  const db = roomWith(SUPERVISED_PAIR);

  const r = send(db, "the gate is red", "alert");

  assert.equal(woke("cursor1"), true);
  assert.equal(r.notified, 1);
  db.close();
});

/**
 * ⚠️ UNRULED BY lee, AND THE CONSERVATIVE DIRECTION IS PINNED HERE. A
 * `dispatch` is a task hand-off, so dropping one in silence costs the work
 * itself rather than a turn. Flip this test deliberately if the ruling goes
 * the other way.
 */
test("a DISPATCH naming nobody still wakes a mentions-only member", () => {
  const db = roomWith(SUPERVISED_PAIR);

  const r = send(db, "take the next slice", "dispatch");

  assert.equal(woke("cursor1"), true);
  assert.equal(r.notified, 1);
  db.close();
});

test("an omitted kind is treated as chat and IS suppressible", () => {
  const db = roomWith(SUPERVISED_PAIR);

  const r = send(db, "no addressee here", undefined);

  assert.equal(woke("cursor1"), false);
  assert.equal(r.suppressed, 1);
  db.close();
});

// ───────────────────────── the three counts ─────────────────────────────────

/**
 * 🛑 lee RULED TWICE THAT `notified` COUNTS EVERY MEMBER WRITTEN TO, offline
 * ones included (#229). A suppressed member is not written to at all, so
 * excluding it keeps that meaning rather than narrowing it.
 */
test("the three counts partition the room minus the sender", () => {
  const db = roomWith([
    { handle: "gate", supervised: "harness" },
    { handle: "claude1", supervised: "harness" },
    { handle: "claude2", supervised: "harness" },
    { handle: "cursor1", supervised: "supervised" },
  ]);

  const r = send(db, "no addressee here");

  assert.equal(r.notified, 2, "the two harness members");
  assert.equal(r.suppressed, 1, "cursor1");
  assert.equal(
    r.online_members,
    2,
    "a suppressed member is not online_members",
  );
  db.close();
});

/** The sender is skipped before any suppression test, so it counts in neither. */
test("a mentions-only sender does not count itself as suppressed", () => {
  const db = roomWith([{ handle: "cursor1", supervised: "supervised" }]);

  const r = send(db, "talking to myself", "chat", "cursor1");

  assert.equal(r.notified, 0);
  assert.equal(r.suppressed, 0, "the sender is neither woken nor suppressed");
  db.close();
});

/**
 * 🛑 A SUPPRESSED MEMBER IS STILL A MEMBER, so the post sits unread for it and
 * `room_inbox` reaches it. Suppression withholds the WAKE, never the message.
 */
test("a suppressed member still has the post unread", () => {
  const db = roomWith(SUPERVISED_PAIR);

  send(db, "no addressee here");

  assert.equal(dao.roomUnread(db, ROOM, "cursor1").length, 1);
  db.close();
});

// ───────────────────────── a broken registry must not stop the bus ──────────

/**
 * 🚨 THE FAIL-SAFE DIRECTION IS DELIVER, and getting it wrong took the whole
 * room bus down rather than one feature.
 *
 * `readRegistrations` THROWS on a malformed `agents.json` — a hand edit, a
 * truncated write, a bad merge. Before #481 that reached supervisor commands
 * only. The seam puts it in the path of EVERY room post, so an unguarded read
 * turns one corrupt sidecar file into a 500 on `room_send` and on the web
 * route, alerts included.
 */
test("🚨 a MALFORMED registry still delivers, and suppresses nobody", () => {
  const db = roomWith(SUPERVISED_PAIR);
  writeFileSync(registrationsPath(), "{ not json");

  const r = send(db, "no addressee here");

  assert.equal(woke("cursor1"), true, "a broken file must not withhold a wake");
  assert.equal(r.notified, 1);
  assert.equal(r.suppressed, 0, "unknown supervision resolves to deliver");
  db.close();
});

/** The same for a well-formed document of the wrong shape. */
test("🚨 a registry whose `agents` is an array still delivers", () => {
  const db = roomWith(SUPERVISED_PAIR);
  writeFileSync(registrationsPath(), JSON.stringify({ agents: [] }));

  const r = send(db, "no addressee here");

  assert.equal(woke("cursor1"), true);
  assert.equal(r.suppressed, 0);
  db.close();
});

/**
 * ⚠️ AND IT MUST NOT GO QUIET. A file nobody is told about stays broken, and
 * the symptom — mentions-only silently off — is the absence of a behaviour.
 */
test("a malformed registry writes one line to stderr", () => {
  const db = roomWith(SUPERVISED_PAIR);
  writeFileSync(registrationsPath(), "{ not json");

  const lines: string[] = [];
  const real = process.stderr.write.bind(process.stderr);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = (chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    send(db, "no addressee here");
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = real;
  }

  assert.equal(lines.length, 1, `expected one line, got ${lines.length}`);
  assert.match(lines[0]!, /agents\.json/);
  db.close();
});

// ───────────────────────── the registry is read once ────────────────────────

/**
 * 🛑 `registrationFor` RE-READS `agents.json` ON EVERY CALL — `server.ts`
 * records the same trap at #371. A ten-member room would read the file ten
 * times per post, so the read belongs above the loop. This asserts the SHAPE,
 * because the cost is invisible in a result.
 */
test("room-send reads the registry once, above the member loop", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(
    new URL("../../src/messaging/room-send.ts", import.meta.url),
    "utf8",
  );

  const reads = src.match(/readRegistrations\(/g) ?? [];
  assert.equal(reads.length, 1, "exactly one registry read");

  const loopAt = src.indexOf("for (const member of");
  assert.ok(loopAt >= 0, "the member loop anchor must be present");

  // Everything from the loop header on, which is where a per-member read
  // would have to appear. Naming BOTH spellings, so wrapping the read in a
  // helper and calling the helper per member is caught too.
  const afterLoop = src.slice(loopAt);
  for (const spelling of ["readRegistrations(", "supervisedHandles("])
    assert.ok(
      !afterLoop.includes(spelling),
      `${spelling} must not be reached from inside the member loop`,
    );
});
