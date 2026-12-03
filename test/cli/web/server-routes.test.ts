import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listenWithRoute,
  type RouteServer,
} from "../../support/route-server.js";
import { DatabaseSync } from "node:sqlite";
import { createServer, request as httpRequest, type Server } from "node:http";
import { migrate } from "../../../src/storage/db.js";
import * as dao from "../../../src/storage/dao.js";
import { route, type RouteContext } from "../../../src/cli/web/server.js";
import { ALL_CAPABILITIES } from "../../../src/cli/web/credential.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 🛑 THIS FILE NEEDS A STATE DIR NOW, because a successful room post reads the
 * supervised-agent registry (#481) and `stateDir()` REFUSES to resolve the
 * operator's live `~/.chat-mcp` under the test runner. Without this the route
 * answers 500 and the only test that notices is the one expecting 200.
 *
 * ⚠️ AFTER the static imports on purpose, and that is safe: `stateDir()` reads
 * `process.env` on every call, so nothing in this file's import graph has
 * captured a path yet. A module that resolved one at import time would need
 * the dynamic-import form the other state-dir tests use.
 */
process.env.CHAT_MCP_HOME ??= mkdtempSync(
  join(tmpdir(), "chat-mcp-serverroutes-"),
);

/** The api credential every request below presents. Minted per process in production. */
const TEST_TOKEN = "test-token-for-route-tests";
const COOKIE = `chat_mcp_api=${TEST_TOKEN}`;

/**
 * 🛑 THESE ENDPOINTS DESTROY DATA. /api/kick deletes an agent and every room
 * membership it holds; /api/rooms/delete deletes a room and every message ever
 * sent to it. Neither comes back.
 *
 * So every refusal below asserts the TARGET SURVIVED, not just the status
 * code. A guard that returns 403 after acting is still a 403.
 *
 * Driven through a real http server rather than a mock req/res, because the
 * Origin guard sits in the request path and a mock is free to not have one.
 */

interface Harness {
  readonly db: DatabaseSync;
  readonly listening: RouteServer;
  readonly origin: string;
}

async function harness(handle = "operator"): Promise<Harness> {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  for (const h of [handle, "peer-a", "peer-b"]) {
    dao.upsertAgent(db, {
      handle: h,
      pid: 1,
      session_id: h,
      display_name: h,
      metadata: {},
    });
  }
  // Assigned after listen; every request is served after that.
  const ctx: RouteContext = {
    handle,
    db,
    sseClients: new Set(),
    port: 0,
    token: TEST_TOKEN,
    capabilities: ALL_CAPABILITIES,
  };
  const listening = await listenWithRoute(route, ctx);
  ctx.port = listening.port;

  return { db, listening, origin: listening.origin };
}

function close(h: Harness): void {
  // ⚠️ close() alone leaves fetch's keep-alive sockets open and the test
  // runner never exits. Measured: the file hung past an 8s per-test timeout.
  h.listening.close();
  h.db.close();
}

/**
 * 🛑 RAW, BECAUSE fetch() CANNOT SET `Host`. It is a forbidden header name and
 * undici drops it silently, so a rebinding test written with fetch quietly
 * tests the Origin check instead and passes for the wrong reason.
 */
function raw(
  h: Harness,
  opts: {
    path: string;
    method?: string;
    host?: string;
    origin?: string;
    body?: string;
  },
): Promise<{ status: number; body: string }> {
  const { port } = new URL(h.origin);
  // The api credential, so these tests exercise the guard they are ABOUT
  // rather than the 401 in front of it. The credential tests send none.
  const headers: Record<string, string> = { Cookie: COOKIE };
  if (opts.host !== undefined) headers.Host = opts.host;
  if (opts.origin !== undefined) headers.Origin = opts.origin;

  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: Number(port),
        path: opts.path,
        method: opts.method ?? "GET",
        headers,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          text += c;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text }),
        );
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

async function post(
  h: Harness,
  path: string,
  body: unknown,
  origin?: string,
): Promise<Response> {
  return fetch(`${h.origin}${path}`, {
    method: "POST",
    headers:
      origin === undefined
        ? { Cookie: COOKIE }
        : { Cookie: COOKIE, Origin: origin },
    body: JSON.stringify(body),
  });
}

// ── The CSRF guard ───────────────────────────────────────────────────────

test("a cross-site POST cannot kick, and the agent survives it", async () => {
  const h = await harness();
  const res = await post(
    h,
    "/api/kick",
    { handle: "peer-a" },
    "https://evil.example",
  );

  assert.equal(res.status, 403);
  assert.match(((await res.json()) as { error: string }).error, /cross-origin/);
  // THE POINT. A refusal that already deleted the row is not a refusal.
  assert.notEqual(dao.getAgent(h.db, "peer-a"), null);
  close(h);
});

test("a cross-site POST cannot delete a room, and the room survives it", async () => {
  const h = await harness();
  dao.joinRoom(h.db, "#ops", "operator");

  const res = await post(
    h,
    "/api/rooms/delete",
    { room: "#ops" },
    "https://evil.example",
  );

  assert.equal(res.status, 403);
  assert.ok(
    dao.isRoomMember(h.db, "#ops", "operator"),
    "#ops was deleted by a refused request",
  );
  close(h);
});

test("the guard reads Origin, not Content-Type: text/plain is refused too", async () => {
  const h = await harness();
  const res = await fetch(`${h.origin}/api/kick`, {
    method: "POST",
    // A CORS-simple request. No preflight, so the browser would send it.
    headers: { "Content-Type": "text/plain", Origin: "https://evil.example" },
    body: JSON.stringify({ handle: "peer-a" }),
  });

  assert.equal(res.status, 403);
  assert.notEqual(dao.getAgent(h.db, "peer-a"), null);
  close(h);
});

test("🚨 DNS REBINDING: a matching Host and Origin pair is still refused", async () => {
  const h = await harness();
  // An attacker who points evil.example at 127.0.0.1 makes the browser send
  // BOTH headers as evil.example. Compared against each other they match,
  // and the request is genuinely same-origin, so replies are readable too.
  const evil = `evil.example:${new URL(h.origin).port}`;
  const res = await raw(h, {
    path: "/api/kick",
    method: "POST",
    host: evil,
    origin: `http://${evil}`,
    body: JSON.stringify({ handle: "peer-a" }),
  });

  assert.equal(res.status, 403);
  assert.match(res.body, /unexpected host/);
  assert.notEqual(
    dao.getAgent(h.db, "peer-a"),
    null,
    "rebinding kicked the agent",
  );
  close(h);
});

test("a rebound GET is refused too, though it carries no Origin to check", async () => {
  const h = await harness();
  const evil = `evil.example:${new URL(h.origin).port}`;
  // An <img> or <script> load sends no Origin at all, so only the Host
  // check can stop this one.
  const res = await raw(h, { path: "/api/whoami", host: evil });

  assert.equal(res.status, 403);
  close(h);
});

test("localhost is accepted as well as 127.0.0.1, since both reach the same server", async () => {
  const h = await harness();
  const port = new URL(h.origin).port;
  const res = await raw(h, {
    path: "/api/kick",
    method: "POST",
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
    body: JSON.stringify({ handle: "nobody" }),
  });

  assert.equal(res.status, 404, "a legitimate localhost caller was blocked");
  close(h);
});

test("the page the server itself serves is not blocked", async () => {
  const h = await harness();
  const res = await post(h, "/api/kick", { handle: "peer-a" }, h.origin);

  assert.equal(res.status, 200);
  assert.equal(dao.getAgent(h.db, "peer-a"), null);
  close(h);
});

test("a request with no Origin at all is not blocked", async () => {
  const h = await harness();
  const res = await post(h, "/api/kick", { handle: "peer-a" });

  assert.equal(res.status, 200);
  close(h);
});

// ── Kick, mirroring the Ink CLI's three refusals ─────────────────────────

test("kick refuses yourself, and you survive it", async () => {
  const h = await harness();
  const res = await post(h, "/api/kick", { handle: "operator" }, h.origin);

  assert.equal(res.status, 400);
  assert.notEqual(dao.getAgent(h.db, "operator"), null);
  close(h);
});

test("kick refuses the system handle", async () => {
  const h = await harness();
  const res = await post(
    h,
    "/api/kick",
    { handle: dao.SYSTEM_HANDLE },
    h.origin,
  );

  assert.equal(res.status, 400);
  close(h);
});

test("kick reports an unregistered handle rather than succeeding quietly", async () => {
  const h = await harness();
  const res = await post(h, "/api/kick", { handle: "nobody" }, h.origin);

  assert.equal(res.status, 404);
  close(h);
});

test("kick refuses a missing handle", async () => {
  const h = await harness();
  const res = await post(h, "/api/kick", {}, h.origin);

  assert.equal(res.status, 400);
  close(h);
});

test("kick removes the agent and its room memberships", async () => {
  const h = await harness();
  dao.joinRoom(h.db, "#ops", "peer-a");

  const res = await post(h, "/api/kick", { handle: "peer-a" }, h.origin);

  assert.equal(res.status, 200);
  assert.equal(dao.getAgent(h.db, "peer-a"), null);
  assert.equal(dao.isRoomMember(h.db, "#ops", "peer-a"), false);
  close(h);
});

// ── Room delete ──────────────────────────────────────────────────────────

test("deleting a room you are not in is refused, and the room survives", async () => {
  const h = await harness();
  dao.joinRoom(h.db, "#theirs", "peer-a");

  const res = await post(h, "/api/rooms/delete", { room: "#theirs" }, h.origin);

  assert.equal(res.status, 403);
  assert.ok(
    dao.isRoomMember(h.db, "#theirs", "peer-a"),
    "a non-member deleted the room",
  );
  close(h);
});

test("a member can delete the room, and its messages go with it", async () => {
  const h = await harness();
  dao.joinRoom(h.db, "#ops", "operator");
  dao.insertMessage(h.db, { from: "operator", to: "#ops", body: "a secret" });
  // By body, not by room: joinRoom posts its own "joined" announcement, so a
  // room-wide count is 2 and asserting 1 fails for a reason that is not the
  // one under test.
  const count = (): number =>
    (
      h.db
        .prepare(
          "SELECT COUNT(*) AS n FROM messages WHERE to_handle = ? AND body = ?",
        )
        .get("#ops", "a secret") as { n: number }
    ).n;
  assert.equal(
    count(),
    1,
    "fixture never stored the message, so its deletion proves nothing",
  );

  const res = await post(h, "/api/rooms/delete", { room: "#ops" }, h.origin);

  assert.equal(res.status, 200);
  assert.equal(dao.isRoomMember(h.db, "#ops", "operator"), false);
  assert.equal(count(), 0);
  close(h);
});

// ── room ownership gates delete (#89) ────────────────────────────────────

/**
 * 🛑 EVERY REFUSAL HERE ASSERTS THE ROOM SURVIVED, per the note at the top of
 * this file. A guard that answers 403 after deleting is still a 403.
 *
 * ⚠️ `joinRoom`'s FIRST joiner becomes `created_by`, so the fixtures below
 * control ownership purely by join order. There is no setter.
 *
 * 🛑 `try/finally` ROUND EVERY ONE, UNLIKE THE TESTS ABOVE. `close(h)` as a
 * trailing statement is skipped when an assertion throws, and the leaked
 * listening server hangs `node --test` with no output at all rather than
 * reporting the failure. Hit while writing this block.
 */

/** The error string a refusal carries. Read ONCE; a Response body is single-use. */
async function errorOf(res: Response): Promise<string> {
  return ((await res.json()) as { error?: string }).error ?? "<no error field>";
}

test("🛑 a member who does NOT own the room cannot delete it, and it survives", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "peer-a"); // peer-a owns it
    dao.joinRoom(h.db, "#ops", "operator"); // the caller is a member, not the owner

    const res = await post(h, "/api/rooms/delete", { room: "#ops" }, h.origin);

    assert.equal(res.status, 403);
    assert.match(await errorOf(res), /only peer-a can delete #ops/);
    assert.equal(
      dao.roomOwner(h.db, "#ops"),
      "peer-a",
      "a non-owner member deleted the room",
    );
  } finally {
    close(h);
  }
});

test("the owner can delete their own room", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator"); // operator owns it
    dao.joinRoom(h.db, "#ops", "peer-a");
    assert.equal(
      dao.roomOwner(h.db, "#ops"),
      "operator",
      "fixture did not make the caller the owner",
    );

    const res = await post(h, "/api/rooms/delete", { room: "#ops" }, h.origin);

    assert.equal(res.status, 200);
    assert.equal(dao.roomOwner(h.db, "#ops"), undefined);
  } finally {
    close(h);
  }
});

test("🛑 ONCE THE OWNER HAS LEFT, ANY MEMBER CAN DELETE — no room is ever locked", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "peer-a"); // peer-a owns it
    dao.joinRoom(h.db, "#ops", "operator");
    dao.leaveRoom(h.db, "#ops", "peer-a"); // and walks out, leaving created_by behind
    // Both are denominators: if either were false this test would pass for a
    // reason that is not the one under test.
    assert.equal(
      dao.roomOwner(h.db, "#ops"),
      "peer-a",
      "leaveRoom cleared created_by, so this case cannot arise",
    );
    assert.equal(
      dao.isRoomMember(h.db, "#ops", "peer-a"),
      false,
      "the owner is still a member, so nothing is being tested",
    );

    const res = await post(h, "/api/rooms/delete", { room: "#ops" }, h.origin);

    assert.equal(res.status, 200, await errorOf(res));
    assert.equal(dao.roomOwner(h.db, "#ops"), undefined);
  } finally {
    close(h);
  }
});

test("a non-member is still refused BEFORE ownership is considered", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#theirs", "peer-a");

    const res = await post(
      h,
      "/api/rooms/delete",
      { room: "#theirs" },
      h.origin,
    );

    assert.equal(res.status, 403);
    // The old message, not the ownership one: a stranger must not learn who
    // owns a room they cannot see.
    const err = await errorOf(res);
    assert.match(err, /not a member/);
    assert.doesNotMatch(err, /peer-a/, `the refusal leaked the owner: ${err}`);
    assert.equal(dao.roomOwner(h.db, "#theirs"), "peer-a");
  } finally {
    close(h);
  }
});

// ── POST /api/messages/clear (#88) ───────────────────────────────────────

/**
 * 🛑 COUNTS ARE READ, NEVER HARDCODED. `joinRoom` posts a SYSTEM join banner,
 * so a room seeded with one message holds two. A literal `1` here passed for
 * the wrong reason and then failed for the right one.
 */
function countTo(h: Harness, target: string): number {
  const row = h.db
    .prepare("SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?")
    .get(target) as { n: number };
  return row.n;
}

test("a member clears a room, gets the count, and the watermarks reset", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator");
    dao.insertMessage(h.db, { from: "operator", to: "#ops", body: "one" });
    dao.insertMessage(h.db, { from: "peer-a", to: "#ops", body: "two" });
    const before = countTo(h, "#ops");

    const res = await post(
      h,
      "/api/messages/clear",
      { target: "#ops" },
      h.origin,
    );

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { cleared: before });
    assert.equal(countTo(h, "#ops"), 0);
    // deleteRoomMessages also zeroes read watermarks. Asserted so a route that
    // only deletes rows fails here rather than silently skipping every member
    // past a stale watermark.
    const read = h.db
      .prepare(
        "SELECT last_read_id AS n FROM room_reads WHERE room_name = ? AND handle = ?",
      )
      .get("#ops", "operator") as { n: number } | undefined;
    assert.equal(read?.n ?? 0, 0);
  } finally {
    close(h);
  }
});

test("a NON-member cannot clear a room, and the messages survive", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "peer-a");
    dao.insertMessage(h.db, { from: "peer-a", to: "#ops", body: "one" });
    const before = countTo(h, "#ops");

    const res = await post(
      h,
      "/api/messages/clear",
      { target: "#ops" },
      h.origin,
    );

    assert.equal(res.status, 403);
    // THE POINT. A refusal that already deleted the rows is not a refusal.
    assert.equal(countTo(h, "#ops"), before);
  } finally {
    close(h);
  }
});

/**
 * ⚠️ The 403 here comes from the Origin guard, which sits AHEAD of routing, so
 * this half passes even with no route at all. The count assertion is the part
 * that is specific to this endpoint, and the test is kept because it fails the
 * day somebody registers the route above the guard.
 */
test("a cross-site POST cannot clear a room, and the messages survive", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator");
    dao.insertMessage(h.db, { from: "operator", to: "#ops", body: "one" });
    const before = countTo(h, "#ops");

    const res = await post(
      h,
      "/api/messages/clear",
      { target: "#ops" },
      "https://evil.example",
    );

    assert.equal(res.status, 403);
    assert.equal(countTo(h, "#ops"), before);
  } finally {
    close(h);
  }
});

test("clearing a DM takes both directions and leaves another peer alone", async () => {
  const h = await harness();
  try {
    // No joinRoom, so no SYSTEM banner. These three are the only rows.
    dao.insertMessage(h.db, {
      from: "operator",
      to: "peer-a",
      body: "mine to a",
    });
    dao.insertMessage(h.db, {
      from: "peer-a",
      to: "operator",
      body: "a to me",
    });
    dao.insertMessage(h.db, {
      from: "operator",
      to: "peer-b",
      body: "mine to b",
    });

    const res = await post(
      h,
      "/api/messages/clear",
      { target: "peer-a" },
      h.origin,
    );

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { cleared: 2 });
    assert.equal(countTo(h, "peer-a"), 0);
    assert.equal(countTo(h, "operator"), 0);
    // A separate pair. Clearing one conversation must not reach another.
    assert.equal(countTo(h, "peer-b"), 1);
  } finally {
    close(h);
  }
});

test("a clear with no target is refused", async () => {
  const h = await harness();
  try {
    const res = await post(h, "/api/messages/clear", {}, h.origin);
    assert.equal(res.status, 400);
  } finally {
    close(h);
  }
});

/**
 * 🛑 THE CLIENT AND SERVER MUST AGREE ON WHAT A ROOM IS. `app.js` calls
 * anything starting with `#` a room and warns that the delete hits everyone.
 * `isRoomName` is stricter, so a malformed name used to fall through to the
 * DM branch, skip the membership check and answer `cleared: 0` as success.
 */
test("a malformed room name is refused, not quietly treated as a DM", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator");
    dao.insertMessage(h.db, { from: "operator", to: "#ops", body: "one" });
    const before = countTo(h, "#ops");

    const res = await post(
      h,
      "/api/messages/clear",
      { target: "#Ops" },
      h.origin,
    );

    assert.equal(res.status, 400);
    // ⚠️ The STATUS alone cannot tell the branches apart — `target required`
    // is also a 400. Without this, a regression routing `#Ops` to the
    // no-target branch stays green.
    assert.match(
      ((await res.json()) as { error: string }).error,
      /is not a valid room name/,
    );
    assert.equal(countTo(h, "#ops"), before);
  } finally {
    close(h);
  }
});

// ── /api/claims (#101) ───────────────────────────────────────────────────

/**
 * 🛑 THE MINUTES ARE THE SERVER'S, NOT THE BROWSER'S. A tab left open
 * overnight would render ages against a stale clock, and the UI already
 * carried one copy of a bus threshold that drifted (the gauge bands, PR 113).
 */
test("a live claim is served with its holder and a server-side age", async () => {
  const h = await harness();
  const now = Date.now();
  dao.insertClaim(h.db, {
    resource: "reset-and-test.sh",
    holder: "peer-a",
    note: "mode=all",
    claimed_at: now - 41 * 60_000,
    expires_at: now + 199 * 60_000,
  });

  const res = await raw(h, { path: "/api/claims" });
  const body = JSON.parse(res.body) as {
    claims: Array<Record<string, unknown>>;
  };

  assert.equal(res.status, 200);
  assert.equal(body.claims.length, 1);
  assert.equal(body.claims[0]?.resource, "reset-and-test.sh");
  assert.equal(body.claims[0]?.holder, "peer-a");
  assert.equal(body.claims[0]?.note, "mode=all");
  assert.equal(body.claims[0]?.held_for_minutes, 41);
  assert.equal(body.claims[0]?.expires_in_minutes, 199);
  close(h);
});

test("a released claim and an expired one are both absent", async () => {
  const h = await harness();
  const now = Date.now();

  const released = dao.insertClaim(h.db, {
    resource: "released-thing",
    holder: "peer-a",
    note: null,
    claimed_at: now - 1000,
    expires_at: now + 60_000,
  });
  assert.ok(released, "insertClaim refused released-thing");
  dao.releaseClaim(h.db, released.id, now);
  dao.insertClaim(h.db, {
    resource: "expired-thing",
    holder: "peer-b",
    note: null,
    claimed_at: now - 120_000,
    expires_at: now - 1,
  });

  const body = JSON.parse((await raw(h, { path: "/api/claims" })).body) as {
    claims: unknown[];
  };

  // 🛑 BOTH, IN ONE TEST. Either alone would pass against a query that
  // filtered on the other condition and ignored this one.
  assert.deepEqual(body.claims, []);
  close(h);
});

test("an empty claims list is an empty array, never a missing key", async () => {
  // The panel renders "(nothing claimed)" from a length check, so a missing
  // key would throw in the browser rather than render the empty state.
  const h = await harness();

  const body = JSON.parse((await raw(h, { path: "/api/claims" })).body) as {
    claims: unknown[];
  };

  assert.deepEqual(body.claims, []);
  close(h);
});

test("a rebound GET to /api/claims is refused like every other route", async () => {
  // It is a read, but it names who is running what on this machine.
  const h = await harness();

  const res = await raw(h, { path: "/api/claims", host: "evil.example.com" });

  assert.equal(res.status, 403);
  close(h);
});

// ── /api/search (#102) ───────────────────────────────────────────────────

/**
 * 🛑 A BLANK TERM MUST NOT RETURN THE TRANSCRIPT, and a wrong escape returns
 * results either way — so both halves are asserted with their denominators.
 */
test("🛑 a blank search is 400, not the whole transcript", async () => {
  const h = await harness();
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "peer-b",
    body: "anything at all",
    kind: "chat",
  });

  for (const q of ["", "%20", "++"]) {
    const res = await raw(h, { path: `/api/search?q=${q}` });
    if (q === "++") continue; // '+' decodes to a space, covered by the blanks above
    assert.equal(res.status, 400, `q=${JSON.stringify(q)} was not refused`);
    assert.doesNotMatch(
      res.body,
      /anything at all/,
      "a refused search returned a message body",
    );
  }
  close(h);
});

test("a search returns the match, newest first, with a snippet and an id", async () => {
  const h = await harness();
  const first = dao.insertMessage(h.db, {
    from: "peer-a",
    to: "#gate",
    body: "CLAIMING the gate",
    kind: "chat",
  });
  const second = dao.insertMessage(h.db, {
    from: "peer-b",
    to: "#gate",
    body: "DONE with the gate",
    kind: "chat",
  });
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "#gate",
    body: "unrelated chatter",
    kind: "chat",
  });

  const body = JSON.parse(
    (await raw(h, { path: "/api/search?q=gate" })).body,
  ) as {
    returned: number;
    truncated: boolean;
    results: Array<Record<string, unknown>>;
  };

  assert.equal(body.returned, 2, "expected 2 of 3");
  assert.equal(body.truncated, false);
  assert.deepEqual(
    body.results.map((r) => r.id),
    [second.id, first.id],
  );
  assert.match(String(body.results[0]?.snippet), /gate/);
  close(h);
});

test("🛑 a percent in the query does not match every message", async () => {
  const h = await harness();
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "#gate",
    body: "the gauge read 100% again",
    kind: "chat",
  });
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "#gate",
    body: "nothing numeric here",
    kind: "chat",
  });
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "#gate",
    body: "nor here",
    kind: "chat",
  });

  const body = JSON.parse(
    (await raw(h, { path: "/api/search?q=100%25" })).body,
  ) as { returned: number };

  assert.equal(
    body.returned,
    1,
    "expected 1 of 3 — the % was treated as a wildcard",
  );
  close(h);
});

test("truncated says so, so a capped list is not read as a total", async () => {
  const h = await harness();
  for (let i = 0; i < 4; i++) {
    dao.insertMessage(h.db, {
      from: "peer-a",
      to: "#gate",
      body: `gate ${i}`,
      kind: "chat",
    });
  }

  const body = JSON.parse(
    (await raw(h, { path: "/api/search?q=gate&limit=2" })).body,
  ) as {
    returned: number;
    limit: number;
    truncated: boolean;
  };

  assert.deepEqual([body.returned, body.limit, body.truncated], [2, 2, true]);
  close(h);
});

test("a search does not move any read watermark through the HTTP path either", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#gate", "peer-a");
    dao.insertMessage(h.db, {
      from: "peer-b",
      to: "#gate",
      body: "CLAIMING the gate",
      kind: "chat",
    });

    // ⚠️ NOT `gate`. `joinRoom` posts "<handle> joined <room>", so a term
    // drawn from the ROOM NAME matches that system message too and the guard
    // below reads 2. The term has to come from the planted body alone.
    const before = h.db
      .prepare("SELECT handle, last_read_id FROM room_reads ORDER BY handle")
      .all();
    const body = JSON.parse(
      (await raw(h, { path: "/api/search?q=CLAIMING" })).body,
    ) as { returned: number };
    assert.equal(
      body.returned,
      1,
      "the fixture has to match or this proves nothing",
    );
    const after = h.db
      .prepare("SELECT handle, last_read_id FROM room_reads ORDER BY handle")
      .all();

    assert.deepEqual(after, before);
  } finally {
    // 🛑 WITHOUT THIS, A FAILED ASSERTION LEAKS THE SERVER AND THE FILE NEVER
    // EXITS — so the real failure is replaced by a timeout that names nothing.
    // Three orphaned runs of this file were alive before it was found.
    close(h);
  }
});

/**
 * 🛑 A DM TARGET USED TO MATCH EVERY DM THAT PEER TOUCHED (#447).
 *
 * The route scopes a peer target to the operator's own thread, so the search
 * box cannot offer a hit the message pane is unable to open. A room target is
 * unaffected — see the DAO tests in `search-scoping.test.ts`.
 */
test("🛑 a DM-targeted search returns only the operator's own thread with that peer", async () => {
  const h = await harness();
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "operator",
    body: "SCOPED to me",
    kind: "chat",
  });
  dao.insertMessage(h.db, {
    from: "operator",
    to: "peer-a",
    body: "SCOPED from me",
    kind: "chat",
  });
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "peer-b",
    body: "SCOPED to a third party",
    kind: "chat",
  });

  const body = JSON.parse(
    (await raw(h, { path: "/api/search?q=SCOPED&target=peer-a" })).body,
  ) as { returned: number; results: Array<{ snippet: string }> };

  assert.equal(body.returned, 2, "expected 2 of 3 — the pair, not the peer");
  assert.deepEqual(body.results.map((r) => r.snippet).sort(), [
    "SCOPED from me",
    "SCOPED to me",
  ]);
  close(h);
});

/** The control: an UNTARGETED search still reads everything, as the UI needs. */
test("an untargeted search still crosses conversations", async () => {
  const h = await harness();
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "operator",
    body: "SCOPED to me",
    kind: "chat",
  });
  dao.insertMessage(h.db, {
    from: "peer-a",
    to: "peer-b",
    body: "SCOPED to a third party",
    kind: "chat",
  });

  const body = JSON.parse(
    (await raw(h, { path: "/api/search?q=SCOPED" })).body,
  ) as {
    returned: number;
  };

  assert.equal(body.returned, 2);
  close(h);
});

test("a rebound GET to /api/search is refused — it reads every room", async () => {
  const h = await harness();

  assert.equal(
    (await raw(h, { path: "/api/search?q=gate", host: "evil.example.com" }))
      .status,
    403,
  );
  close(h);
});

// ── POST /api/messages body cap (claude1's review of PR 128) ─────────────

/**
 * 🛑 A CLIENT ERROR MUST NOT BE REPORTED AS A SERVER ERROR.
 *
 * `sendToRoom` enforces the 64 KB cap for every caller. The web handler did
 * not wrap it, so the throw reached the `createServer` catch-all and the
 * client got a 500 for its own oversized request.
 */
test("🚨 an over-cap room post is a 400, not a 500", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator");

    const res = await post(
      h,
      "/api/messages",
      { target: "#ops", body: "a".repeat(64 * 1024 + 1) },
      h.origin,
    );

    assert.equal(res.status, 400);
    assert.match(await errorOf(res), /exceeds 65536-byte cap/);
  } finally {
    close(h);
  }
});

/**
 * 🚨 `suppressed` IS THE FIELD THAT EXPLAINS A SILENT NON-DELIVERY, and the
 * web composer is where the operator posts from (#481).
 *
 * The failure shape: an unaddressed `chat` post to a room of mentions-only
 * members succeeds, wakes nobody, and the client is told only `id` and
 * `sent_at`. There is no number on that surface saying why.
 *
 * ⚠️ `notified` AND `online_members` WERE ALREADY MISSING HERE. Two thirds of
 * this is a pre-existing gap; what is new is the one field whose entire job is
 * to be read after a zero.
 *
 * 🛑 THE BROWSER DOES NOT RENDER THEM YET. `app.js` reads the response and
 * uses neither, so this closes the API half only. Asserting the payload is
 * what makes the remaining half a render change rather than a hunt.
 */
test("🚨 a room post returns all three delivery counts", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator");
    dao.joinRoom(h.db, "#ops", "peer-a");

    const res = await post(
      h,
      "/api/messages",
      { target: "#ops", body: "hello" },
      h.origin,
    );

    assert.equal(res.status, 200);
    const payload = (await res.json()) as Record<string, unknown>;

    assert.deepEqual(
      Object.keys(payload).sort(),
      ["id", "notified", "online_members", "sent_at", "suppressed"].sort(),
      "the whole shape, so a dropped key cannot pass unseen",
    );
    assert.equal(payload.notified, 1, "peer-a, and not the sender");
    assert.equal(payload.suppressed, 0, "nobody here is supervised");
  } finally {
    close(h);
  }
});

/** ⚠️ The control. A body at the cap must still post, or the guard is just off. */
test("🚨 control — a room post AT the cap still succeeds", async () => {
  const h = await harness();
  try {
    dao.joinRoom(h.db, "#ops", "operator");

    const res = await post(
      h,
      "/api/messages",
      { target: "#ops", body: "a".repeat(64 * 1024) },
      h.origin,
    );

    assert.equal(res.status, 200);
  } finally {
    close(h);
  }
});

// ── POST /api/mentions-only, the operator's Direct Mentions Only switch ─────

/**
 * 🛑 lee RULED THE SWITCH IS THE OPERATOR'S, NOT THE AGENT'S — `#mcp` 20401,
 * *"the user. it should be configurable."*
 *
 * So there is no MCP tool for it. An agent cannot choose its own wake rule,
 * which also means it cannot opt out of a review request.
 *
 * ⚠️ `admin`, NOT `write`, AND THE REASON IS `context-gate`'s. The supervisor
 * holds a `write` credential, and a `write` tier would let it silence every
 * agent it manages against an untagged post. That is the gate argument in
 * slower motion: smaller than a restart, same shape.
 */

const mentionsOnlyOf = (h: Harness, handle: string) =>
  dao.getAgent(h.db, handle)?.mentions_only;

test("🚨 the operator turns Direct Mentions Only ON for one agent", async () => {
  const h = await harness();
  try {
    assert.equal(mentionsOnlyOf(h, "peer-a"), null, "unset to begin with");

    const res = await post(
      h,
      "/api/mentions-only",
      { handle: "peer-a", mentions_only: 1 },
      h.origin,
    );

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      handle: "peer-a",
      mentions_only: 1,
    });
    assert.equal(mentionsOnlyOf(h, "peer-a"), 1, "and it reached the row");
  } finally {
    close(h);
  }
});

/** 0 is a CHOICE and must not be stored as an unset. */
test("🚨 0 is stored as 0, never as null", async () => {
  const h = await harness();
  try {
    await post(
      h,
      "/api/mentions-only",
      { handle: "peer-a", mentions_only: 1 },
      h.origin,
    );

    const res = await post(
      h,
      "/api/mentions-only",
      { handle: "peer-a", mentions_only: 0 },
      h.origin,
    );

    assert.equal(res.status, 200);
    assert.equal(mentionsOnlyOf(h, "peer-a"), 0, "0, not null");
  } finally {
    close(h);
  }
});

/** null clears the override, so the computed default applies again. */
test("null clears the override back to unset", async () => {
  const h = await harness();
  try {
    await post(
      h,
      "/api/mentions-only",
      { handle: "peer-a", mentions_only: 1 },
      h.origin,
    );

    const res = await post(
      h,
      "/api/mentions-only",
      { handle: "peer-a", mentions_only: null },
      h.origin,
    );

    assert.equal(res.status, 200);
    assert.equal(mentionsOnlyOf(h, "peer-a"), null);
  } finally {
    close(h);
  }
});

/**
 * ⚠️ TYPE-CHECKED, NOT PRESENCE-CHECKED, for the reason `context-gate` carries:
 * a non-string handle reached `getAgent` and came back as a raw driver message,
 * a 500 where every other bad input gets a clean 400.
 */
test("🚨 a non-string handle is a 400, not a 500", async () => {
  const h = await harness();
  try {
    const res = await post(
      h,
      "/api/mentions-only",
      { handle: 7, mentions_only: 1 },
      h.origin,
    );

    assert.equal(res.status, 400);
    assert.match(await errorOf(res), /handle must be a string/);
  } finally {
    close(h);
  }
});

test("a missing handle is a 400 — there is no global layer here", async () => {
  const h = await harness();
  try {
    const res = await post(
      h,
      "/api/mentions-only",
      { mentions_only: 1 },
      h.origin,
    );

    assert.equal(res.status, 400);
    assert.match(await errorOf(res), /handle is required/);
  } finally {
    close(h);
  }
});

/**
 * 🛑 THE VALUE IS AN ENUM OF THREE, NOT A NUMBER. `2` is not "more on", and
 * storing it would make `resolveMentionsOnly` read truthy for a value nothing
 * in the UI can produce.
 */
test("🚨 anything but 1, 0 or null is a 400, and the row is untouched", async () => {
  const h = await harness();
  try {
    for (const bad of [2, -1, "1", true, 1.5, {}]) {
      const res = await post(
        h,
        "/api/mentions-only",
        { handle: "peer-a", mentions_only: bad },
        h.origin,
      );

      assert.equal(res.status, 400, `${JSON.stringify(bad)} must be refused`);
      assert.match(await errorOf(res), /mentions_only must be/);
    }

    assert.equal(mentionsOnlyOf(h, "peer-a"), null, "no refusal wrote a value");
  } finally {
    close(h);
  }
});

/**
 * ⚠️ AN UPDATE AGAINST A MISSING ROW IS A SILENT NO-OP IN SQL, which is why
 * `setAgentMentionsOnly` returns a boolean. A 200 here would tell the operator
 * a toggle landed on an agent that does not exist.
 */
test("🚨 an unknown handle is a 404, not a silent success", async () => {
  const h = await harness();
  try {
    const res = await post(
      h,
      "/api/mentions-only",
      { handle: "nobody", mentions_only: 1 },
      h.origin,
    );

    assert.equal(res.status, 404);
    assert.match(await errorOf(res), /unknown agent: nobody/);
  } finally {
    close(h);
  }
});
