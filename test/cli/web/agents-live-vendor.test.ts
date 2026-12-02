import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RouteContext } from "../../../src/cli/web/server.js";
import {
  listenWithRoute,
  type RouteServer,
} from "../../support/route-server.js";

// 🛑 BEFORE any import that resolves a state path. `registrations.ts` reads
// `agents.json` out of the state dir.
process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "cm-live-vendor-"));

const { migrate } = await import("../../../src/storage/db.js");
const dao = await import("../../../src/storage/dao.js");
const { route } = await import("../../../src/cli/web/server.js");
const { COOKIE_NAME, ALL_CAPABILITIES } =
  await import("../../../src/cli/web/credential.js");
const { registerAgent } =
  await import("../../../src/supervise/registrations.js");
const { WakeListener } = await import("../../../src/supervise/socket.js");

/**
 * `/api/agents/live` carries each child's vendor — #482 slice 2b.
 *
 * 🛑 BOTH PAYLOADS OR NEITHER. One supervised agent owns a Peers row AND an
 * Agents row, so a field on `/api/whoami` alone labels one of its two rows and
 * leaves the other blank. That is the condition this slice's own
 * declared-beats-detected rule exists to prevent, in a second pair of panels.
 *
 * `reports_context` is the precedent and it is on both payloads for this
 * reason. Raised by claude1 reviewing PR 503.
 */

const TOKEN = "token-for-the-live-vendor-tests";
const COOKIE = `${COOKIE_NAME}=${TOKEN}`;

interface Harness {
  readonly db: DatabaseSync;
  readonly listening: RouteServer;
  readonly origin: string;
}

async function harness(): Promise<Harness> {
  const db = new DatabaseSync(":memory:");
  migrate(db);

  const ctx: RouteContext = {
    handle: "operator",
    db,
    sseClients: new Set(),
    port: 0,
    token: TOKEN,
    capabilities: ALL_CAPABILITIES,
  };
  const listening = await listenWithRoute(route, ctx);
  ctx.port = listening.port;

  return { db, listening, origin: listening.origin };
}

function close(h: Harness): void {
  h.listening.close();
  h.db.close();
}

async function vendorsByHandle(h: Harness): Promise<Record<string, unknown>> {
  const res = await fetch(`${h.origin}/api/agents/live`, {
    headers: { Cookie: COOKIE },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    agents: { handle: string; child: { vendor?: unknown } | null }[];
  };

  return Object.fromEntries(
    body.agents.map((a) => [
      a.handle,
      a.child === null ? null : a.child.vendor,
    ]),
  );
}

/**
 * 🛑 A MIXED FLEET IN ONE RESPONSE, for the reason
 * `agents-live-default-stop-mode.test.ts` records: a fleet of one cannot tell
 * a per-handle resolver from a handler answering a constant.
 */
test("🛑 each live child carries its own vendor, resolved per handle", async (t) => {
  const h = await harness();
  t.after(() => close(h));

  registerAgent("live-claude", { vendor: "claude", mode: "host" });
  registerAgent("live-cursor", { vendor: "cursor", mode: "host" });

  for (const handle of ["live-claude", "live-cursor"]) {
    dao.upsertAgent(h.db, {
      handle,
      pid: process.pid,
      session_id: handle,
      display_name: handle,
      metadata: { kind: "agent" },
    });
  }

  const a = await WakeListener.bind("live-claude", () => ({ ok: true }));
  const b = await WakeListener.bind("live-cursor", () => ({ ok: true }));
  t.after(async () => {
    await a.close();
    await b.close();
  });

  assert.deepEqual(await vendorsByHandle(h), {
    "live-claude": "claude",
    "live-cursor": "cursor",
  });
});

/**
 * 🛑 THE SAME PRECEDENCE AS `/api/whoami`, ASSERTED SEPARATELY. Two handlers
 * resolve this field, so one obeying declared-beats-detected says nothing
 * about the other.
 *
 * The `live-detected` row is the positive control: without it a handler
 * answering a flat declared value would satisfy this test.
 */
test("🛑 a DECLARED vendor beats the detected one on the Agents payload too", async (t) => {
  const h = await harness();
  t.after(() => close(h));

  registerAgent("live-declared", { vendor: "cursor", mode: "host" });

  dao.upsertAgent(h.db, {
    handle: "live-declared",
    pid: process.pid,
    session_id: "live-declared",
    display_name: "live-declared",
    metadata: { kind: "agent", vendor: "claude" },
  });
  dao.upsertAgent(h.db, {
    handle: "live-detected",
    pid: process.pid,
    session_id: "live-detected",
    display_name: "live-detected",
    metadata: { kind: "agent", vendor: "claude" },
  });

  const a = await WakeListener.bind("live-declared", () => ({ ok: true }));
  const b = await WakeListener.bind("live-detected", () => ({ ok: true }));
  t.after(async () => {
    await a.close();
    await b.close();
  });

  assert.deepEqual(await vendorsByHandle(h), {
    "live-declared": "cursor",
    "live-detected": "claude",
  });
});
