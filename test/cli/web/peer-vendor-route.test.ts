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

process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "cm-peer-vendor-"));

const { migrate } = await import("../../../src/storage/db.js");
const dao = await import("../../../src/storage/dao.js");
const { route } = await import("../../../src/cli/web/server.js");
const { COOKIE_NAME, ALL_CAPABILITIES } =
  await import("../../../src/cli/web/credential.js");
const { registrationsPath, ensureRegistrationsDir } = await (async () => {
  const mod = await import("../../../src/supervise/registrations.js");
  const paths = await import("../../../src/util/paths.js");
  return {
    registrationsPath: mod.registrationsPath,
    ensureRegistrationsDir: paths.ensureStateDir,
  };
})();

/**
 * Each peer row in `/api/whoami` carries the vendor its row can be LABELLED
 * with — #482 slice 2b.
 *
 * 🛑 TWO SOURCES FEED ONE FIELD, AND THE DECLARED ONE WINS. `agents.json` is
 * what an operator TYPED for a supervised agent; `metadata.vendor` is what the
 * shim INFERRED from one environment variable. A statement outranks an
 * inference, and letting detection win would silently relabel a registration
 * the operator can see in the Registrations panel.
 *
 * 🛑 RESOLVED HERE, NOT IN THE BROWSER. `agents.json` is a state-directory
 * file the browser cannot read, which is the same reason `reports_context` is
 * resolved in this handler.
 */

const TOKEN = "token-for-the-peer-vendor-tests";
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

function peerWith(
  db: DatabaseSync,
  handle: string,
  metadata: Record<string, unknown>,
): void {
  dao.upsertAgent(db, {
    handle,
    pid: process.pid,
    session_id: handle,
    display_name: handle,
    metadata: { kind: "agent", ...metadata },
  });
}

function withRegistrations(agents: Record<string, unknown>): () => void {
  ensureRegistrationsDir();
  writeFileSync(registrationsPath(), JSON.stringify({ agents }));

  return () => rmSync(registrationsPath(), { force: true });
}

async function peers(h: Harness): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${h.origin}/api/whoami`, {
    headers: { cookie: COOKIE },
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { peers: Record<string, unknown>[] };

  return body.peers;
}

function peer(
  rows: Record<string, unknown>[],
  handle: string,
): Record<string, unknown> {
  const found = rows.find((p) => p.handle === handle);
  assert.ok(found, `no peer row for ${handle}`);

  return found;
}

test("an undeclared peer is labelled with the vendor its shim detected", async (t) => {
  const h = await harness();
  t.after(() => close(h));

  peerWith(h.db, "detected-only", { vendor: "claude" });

  assert.equal(
    peer(await peers(h), "detected-only").vendor,
    "claude",
    "the shim's detection never reached the sidebar, so the row reads unknown",
  );
});

test("🛑 a DECLARED vendor wins over the one the shim detected", async (t) => {
  const h = await harness();
  t.after(() => close(h));
  t.after(
    withRegistrations({ "declared-peer": { vendor: "cursor", mode: "host" } }),
  );

  peerWith(h.db, "declared-peer", { vendor: "claude" });

  assert.equal(
    peer(await peers(h), "declared-peer").vendor,
    "cursor",
    "detection overwrote what the operator typed, so one agent is labelled two ways in two panels",
  );
});

test("a peer with neither source reports a null vendor, never a guess", async (t) => {
  const h = await harness();
  t.after(() => close(h));

  peerWith(h.db, "unknown-peer", {});

  assert.equal(
    peer(await peers(h), "unknown-peer").vendor,
    null,
    "an unknown vendor must be null, so the row can say so instead of guessing",
  );
});
