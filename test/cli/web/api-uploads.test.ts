import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RouteServer } from "../../support/route-server.js";
import type { RouteContext } from "../../../src/cli/web/server.js";
import type { Capability } from "../../../src/cli/web/credential.js";

// 🛑 BEFORE any import that resolves a state path. The route WRITES under it.
process.env.CHAT_MCP_HOME = mkdtempSync(
  join(tmpdir(), "chat-mcp-api-uploads-"),
);

/**
 * 🛑 A SMALL CAP, SO THE OVERSIZED BODY IS TINY. With the 10 MB default the
 * client is still writing megabytes when the server answers, and its own write
 * fails with `EPIPE` before it reads the status — MEASURED, 4 of 6 runs red.
 * A few KB fits the socket buffer, so the refusal is deterministic.
 */
process.env.CHAT_MCP_UPLOAD_MAX_BYTES = "1024";

const { listenWithRoute } = await import("../../support/route-server.js");
const { migrate } = await import("../../../src/storage/db.js");
const { route, uploadMaxBytes } =
  await import("../../../src/cli/web/server.js");
const { ALL_CAPABILITIES, COOKIE_NAME } =
  await import("../../../src/cli/web/credential.js");
const { STATE_FILE_MODE, uploadsDir } =
  await import("../../../src/util/paths.js");

const TOKEN = "token-for-upload-tests";
const COOKIE = `${COOKIE_NAME}=${TOKEN}`;

interface Harness {
  readonly db: DatabaseSync;
  readonly listening: RouteServer;
  readonly origin: string;
}

async function harness(
  capabilities: readonly Capability[] = ALL_CAPABILITIES,
): Promise<Harness> {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const ctx: RouteContext = {
    handle: "operator",
    db,
    sseClients: new Set(),
    port: 0,
    token: TOKEN,
    capabilities,
  };
  const listening = await listenWithRoute(route, ctx);
  ctx.port = listening.port;

  return { db, listening, origin: listening.origin };
}

function close(h: Harness): void {
  h.listening.close();
  h.db.close();
}

/** Every file under the uploads tree, so "nothing was written" is measurable. */
function savedFiles(): string[] {
  const out: string[] = [];
  let tokens: string[];
  try {
    tokens = readdirSync(uploadsDir());
  } catch {
    return out;
  }
  for (const t of tokens) {
    for (const f of readdirSync(join(uploadsDir(), t))) out.push(join(t, f));
  }

  return out;
}

function upload(
  h: Harness,
  name: string,
  // 🛑 BYTES GO IN A `Blob`. `BodyInit` here comes from undici's types, and a
  // bare `Uint8Array` is not assignable to it — `tsc` refuses the call.
  body: Blob | string,
  cookie: string = COOKIE,
): Promise<Response> {
  return fetch(`${h.origin}/api/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { Origin: h.origin, Cookie: cookie },
    body,
  });
}

// ── The happy path ───────────────────────────────────────────────────────

test("an uploaded file lands on disk and the response names its path", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await upload(h, "notes.txt", "hello drop");

  assert.equal(res.status, 200);
  const body = (await res.json()) as { path?: string; name?: string };
  assert.equal(body.name, "notes.txt");
  assert.ok(body.path, "no path in the response");
  // 🛑 THE BYTES, not just the status. A 200 over an empty file is a lie.
  assert.equal(readFileSync(body.path as string, "utf8"), "hello drop");
  assert.ok(
    (body.path as string).startsWith(`${uploadsDir()}/`),
    `${body.path} is not under ${uploadsDir()}`,
  );
});

/** Binary, because a text-only round trip passes with a utf8 re-encode in it. */
test("🛑 BINARY bytes survive the round trip, not just text", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const bytes = new Uint8Array([0x00, 0xff, 0x80, 0x0a, 0x01, 0xfe]);
  const res = await upload(h, "blob.bin", new Blob([bytes]));

  assert.equal(res.status, 200);
  const { path } = (await res.json()) as { path: string };
  assert.deepEqual(new Uint8Array(readFileSync(path)), bytes);
});

test("🛑 the saved file is 0600, so another local account cannot read it", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await upload(h, "secret.txt", "x");
  const { path } = (await res.json()) as { path: string };

  assert.equal(statSync(path).mode & 0o777, STATE_FILE_MODE);
});

test("two uploads of ONE filename both survive, because the token differs", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const a = (await (await upload(h, "same.txt", "first")).json()) as {
    path: string;
  };
  const b = (await (await upload(h, "same.txt", "second")).json()) as {
    path: string;
  };

  assert.notEqual(a.path, b.path);
  assert.equal(readFileSync(a.path, "utf8"), "first");
  assert.equal(readFileSync(b.path, "utf8"), "second");
});

// ── The cap ──────────────────────────────────────────────────────────────

/**
 * 🛑 THIS TEST IS THE ONE MOST LIKELY TO BE VACUOUS. A fixture smaller than
 * the cap passes with the cap absent entirely, so it POSTs OVER the cap and
 * asserts the refusal STATUS — and that nothing was written.
 */
test("🛑 an upload over the cap is refused AND leaves nothing on disk", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await upload(
    h,
    "huge.bin",
    new Blob([new Uint8Array(uploadMaxBytes() * 4).fill(0x41)]),
  );

  assert.equal(res.status, 413);
  // THE POINT. A refusal that already wrote the file is not a refusal.
  assert.equal(savedFiles().length, before);
});

/**
 * 🛑 THE OTHER CAP BRANCH. A `Content-Length` over the cap is refused before
 * the body is read; a CHUNKED body has no declared length, so only the running
 * total can stop it. Without this the streaming check is dead code the first
 * test never reaches.
 *
 * ⚠️ AND IT IS THE BRANCH THAT CLOSES THE SOCKET. A refusal written after the
 * socket is destroyed reaches the client as `UND_ERR_SOCKET` with 0 bytes
 * read — measured — so this asserts the STATUS, not merely that it failed.
 */
test("🛑 a CHUNKED body over the cap is refused with a 413, not a dropped socket", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const chunk = new Uint8Array(256).fill(0x41);
  let sent = 0;

  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent > uploadMaxBytes() * 4) {
        c.close();

        return;
      }
      sent += chunk.length;
      c.enqueue(chunk.slice());
    },
  });

  const res = await fetch(`${h.origin}/api/uploads?name=chunked.bin`, {
    method: "POST",
    headers: { Origin: h.origin, Cookie: COOKIE },
    body,
    // Required by undici to stream a request body at all.
    duplex: "half",
  } as RequestInit & { duplex: "half" });

  assert.equal(res.status, 413);
  assert.equal(savedFiles().length, before);
});

test("⚠️ control — a payload just UNDER the cap is accepted", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await upload(
    h,
    "big.bin",
    new Blob([new Uint8Array(uploadMaxBytes()).fill(0x41)]),
  );

  assert.equal(res.status, 200);
});

// ── Refusals ─────────────────────────────────────────────────────────────

/**
 * 🛑 THE CAP THE ROUTE USES AND THE CAP THIS FILE SETS MUST BE THE SAME ONE.
 * Every size test here is derived from `uploadMaxBytes()`, so if the route read
 * the 10 MB default instead, the "over the cap" body would be 4 KB and would be
 * ACCEPTED — the refusal tests would then pass only by accident.
 */
test("🛑 the cap is read from the environment, not baked in at import", () => {
  assert.equal(uploadMaxBytes(), 1024);
});

/**
 * 🛑 THE BROWSER CANNOT GUESS THE CAP, so it is served. A drop uses it to
 * refuse a doomed upload before sending megabytes, and `uploadRefusal` in
 * `logic.js` treats an absent cap as "refuse nothing" — so a missing key here
 * silently turns the client-side check off rather than breaking anything.
 *
 * ⚠️ IT ASSERTS THE SERVED VALUE EQUALS THIS FILE'S OWN 1024, not merely that
 * the key exists. A hardcoded 10 MB in the payload would pass a presence check.
 */
test("🛑 /api/whoami serves the upload cap, and it is the one the route enforces", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await fetch(`${h.origin}/api/whoami`, {
    headers: { Cookie: COOKIE },
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as { upload_max_bytes?: number };
  assert.equal(body.upload_max_bytes, uploadMaxBytes());
  assert.equal(body.upload_max_bytes, 1024);
});

test("🛑 a traversing name is refused and writes nothing outside the uploads dir", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;

  for (const name of ["../escape.txt", "a/b.txt", "..", ""]) {
    const res = await upload(h, name, "payload");

    assert.equal(res.status, 400, `${JSON.stringify(name)} was not refused`);
  }
  assert.equal(savedFiles().length, before);
});

test("a POST with no name at all is refused", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await fetch(`${h.origin}/api/uploads`, {
    method: "POST",
    headers: { Origin: h.origin, Cookie: COOKIE },
    body: "payload",
  });

  assert.equal(res.status, 400);
});

test("an empty body is refused rather than saved as a 0-byte file", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await upload(h, "empty.txt", "");

  assert.equal(res.status, 400);
  assert.equal(savedFiles().length, before);
});

test("🛑 an uncredentialed upload is refused AND nothing is written", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await fetch(`${h.origin}/api/uploads?name=sneak.txt`, {
    method: "POST",
    headers: { Origin: h.origin },
    body: "payload",
  });

  assert.equal(res.status, 401);
  assert.equal(savedFiles().length, before);
});

/** The route writes to the operator's disk, so `read` alone must not reach it. */
test("🛑 a read-only credential cannot upload, and nothing is written", async (t) => {
  const h = await harness(["read"]);
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await upload(h, "readonly.txt", "payload");

  assert.equal(res.status, 403);
  assert.equal(savedFiles().length, before);
});

/**
 * 🛑 THE CONTROL THAT PINS THE TIER. Without it the read-only 403 above passes
 * just as happily if the route fell to the `admin` fallback, which is the
 * failure #240 recorded — a `write` credential silently 403ing on a route
 * nobody classified.
 */
test("🛑 a WRITE-only credential CAN upload, so the route is not on the admin fallback", async (t) => {
  const h = await harness(["write"]);
  t.after(() => close(h));
  const res = await upload(h, "writer.txt", "payload");

  assert.equal(res.status, 200);
});

test("a cross-site upload is refused, and nothing is written", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await fetch(`${h.origin}/api/uploads?name=csrf.txt`, {
    method: "POST",
    headers: { Origin: "http://evil.example", Cookie: COOKIE },
    body: "payload",
  });

  assert.equal(res.status, 403);
  assert.equal(savedFiles().length, before);
});

test("a GET on the upload route is not a read surface", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await fetch(`${h.origin}/api/uploads?name=x.txt`, {
    headers: { Cookie: COOKIE },
  });

  assert.notEqual(res.status, 200);
});

/**
 * 🛑 A 400, NOT A 500. The name is `basename`-equal and separator-free, so it
 * passes every other rule and reaches `writeFileSync`, which throws
 * `ENAMETOOLONG`. An unhandled throw in the route is a 500 with no body.
 */
test("🛑 a name over 255 bytes is refused with a 400 and writes nothing", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await upload(h, "x".repeat(256), "payload");

  assert.equal(res.status, 400);
  assert.equal(savedFiles().length, before);
});

/**
 * 🛑 `searchParams.get` DECODES LENIENTLY AND `decodeURIComponent` DOES NOT.
 * A malformed escape throws `URIError` in the latter, BEFORE any predicate can
 * see a name — so the route's choice of `searchParams` is load-bearing, not a
 * style preference. This test is what stops a later "tidy-up" swapping it for
 * a decode and turning every malformed query into a 500.
 *
 * ⚠️ `%zz` IS A LITERAL FILENAME HERE, not a traversal. It stays inside the
 * token dir, which is why it is a 200 rather than a refusal.
 */
test("🛑 a malformed percent-escape in the name is NOT a 500", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const res = await fetch(`${h.origin}/api/uploads?name=%zz`, {
    method: "POST",
    headers: { Origin: h.origin, Cookie: COOKIE },
    body: "payload",
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as { name?: string; path?: string };
  assert.equal(body.name, "%zz");
  assert.ok(
    (body.path as string).startsWith(`${uploadsDir()}/`),
    `${body.path} is not under ${uploadsDir()}`,
  );
});

/**
 * 🛑 THE CONTROL FOR THE TEST ABOVE. `%2e%2e%2f` is a WELL-FORMED escape, so
 * `searchParams.get` decodes it to `../` and the name predicate refuses it.
 * Without this, "lenient decoding" would read as "no decoding at all".
 */
test("🛑 a well-formed escape IS decoded, so %2e%2e%2f is refused as traversal", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  const before = savedFiles().length;
  const res = await fetch(`${h.origin}/api/uploads?name=%2e%2e%2fescape.txt`, {
    method: "POST",
    headers: { Origin: h.origin, Cookie: COOKIE },
    body: "payload",
  });

  assert.equal(res.status, 400);
  assert.equal(savedFiles().length, before);
});
