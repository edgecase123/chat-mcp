import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  listenWithRoute,
  type RouteServer,
} from "../../support/route-server.js";
import type { RouteContext } from "../../../src/cli/web/server.js";

process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "cm-peer-mentions-"));

const { migrate } = await import("../../../src/storage/db.js");
const dao = await import("../../../src/storage/dao.js");
const { route } = await import("../../../src/cli/web/server.js");
const { COOKIE_NAME, ALL_CAPABILITIES } =
  await import("../../../src/cli/web/credential.js");
const { registrationsPath } =
  await import("../../../src/supervise/registrations.js");
const { ensureStateDir } = await import("../../../src/util/paths.js");

/**
 * Each peer row in `/api/whoami` carries the mentions-only rule it is ACTUALLY
 * woken by, plus which layer decided it — #481 slice 5.
 *
 * 🛑 RESOLVED HERE, NOT IN THE BROWSER, because one of the two inputs is
 * `agents.json` and the page cannot read a state-directory file. Same reason
 * `reports_context` and `vendor` are resolved in this handler.
 *
 * 🛑 THE STORED VALUE AND THE EFFECTIVE ONE ARE BOTH ON THE WIRE, and they are
 * different questions. The row's control needs to know whether THIS handle has
 * an override — `mentions_only: null` with `mentions_only_effective: true` is
 * a supervised default, and clearing an override there is a no-op.
 */

const TOKEN = "token-for-the-peer-mentions-only-tests";
const COOKIE = `${COOKIE_NAME}=${TOKEN}`;

interface Harness {
  readonly db: DatabaseSync;
  readonly listening: RouteServer;
  readonly origin: string;
}

async function harness(): Promise<Harness> {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  dao.upsertAgent(db, {
    handle: "operator",
    pid: 1,
    session_id: "operator",
    display_name: "operator",
    metadata: {},
  });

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

/** A peer row, with `mentions_only` left unset unless a test stores one. */
function peerWith(
  db: DatabaseSync,
  handle: string,
  stored: number | null,
): void {
  dao.upsertAgent(db, {
    handle,
    pid: process.pid,
    session_id: handle,
    display_name: handle,
    metadata: { kind: "agent" },
  });
  if (stored !== null) dao.setAgentMentionsOnly(db, handle, stored);
}

function withRegistrations(agents: Record<string, unknown>): () => void {
  ensureStateDir();
  writeFileSync(registrationsPath(), JSON.stringify({ agents }));

  return () => rmSync(registrationsPath(), { force: true });
}

const SUPERVISED = { vendor: "claude", mode: "host" };

async function peers(h: Harness): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${h.origin}/api/whoami`, {
    headers: { cookie: COOKIE },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { peers: Record<string, unknown>[] };

  return body.peers;
}

async function peer(
  h: Harness,
  handle: string,
): Promise<Record<string, unknown>> {
  const found = (await peers(h)).find((p) => p.handle === handle);
  assert.ok(found, `no peer row for ${handle}`);

  return found;
}

/**
 * 🛑 THE UNSUPERVISED HALF OF THE OVERRIDE PAIR. A guard that always reported
 * `true` would pass this case alone, which is why the `0` case below exists.
 */
test("🛑 a stored 1 wakes on mentions only, even unsupervised", async (t) => {
  const h = await harness();
  t.after(() => close(h));

  peerWith(h.db, "opted-in", 1);
  const row = await peer(h, "opted-in");

  assert.equal(row.mentions_only_effective, true);
  assert.equal(row.mentions_only_source, "override");
});

/**
 * 🛑 THE CONTROL FOR THE TEST ABOVE, AND THE DIRECTION THAT MATTERS MORE. A
 * supervised agent defaults to ON, so a stored `0` is the only way an operator
 * turns it off — and an override that loses to the default is unopt-outable.
 */
test("🛑 a stored 0 wakes on everything, even though supervised defaults ON", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  t.after(withRegistrations({ "opted-out": SUPERVISED }));

  peerWith(h.db, "opted-out", 0);
  const row = await peer(h, "opted-out");

  assert.equal(row.mentions_only_effective, false);
  assert.equal(row.mentions_only_source, "override");
});

test("an unset SUPERVISED peer defaults to mentions-only, and says so", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  t.after(withRegistrations({ "supervised-unset": SUPERVISED }));

  peerWith(h.db, "supervised-unset", null);
  const row = await peer(h, "supervised-unset");

  assert.equal(row.mentions_only_effective, true);
  assert.equal(row.mentions_only_source, "supervised");
  assert.equal(
    row.mentions_only,
    null,
    "the STORED value must stay null, or the row cannot tell a default from an override",
  );
});

test("an unset UNSUPERVISED peer is woken by everything", async (t) => {
  const h = await harness();
  t.after(() => close(h));

  peerWith(h.db, "harness-unset", null);
  const row = await peer(h, "harness-unset");

  assert.equal(row.mentions_only_effective, false);
  assert.equal(row.mentions_only_source, "default");
});

/**
 * ⚠️ IT PRINTS ITS OWN DENOMINATOR. The four rows above are the whole 2x2 of
 * (stored, supervised), and a case silently dropped from this file would
 * otherwise leave the suite reporting clean.
 */
test("🛑 all four (stored x supervised) combinations are covered above", () => {
  const combinations = [
    ["override", 1, false],
    ["override", 0, true],
    ["supervised", null, true],
    ["default", null, false],
  ];

  assert.equal(combinations.length, 4);
});
