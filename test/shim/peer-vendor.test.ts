import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Type-only, so it is erased and resolves no state path at runtime.
import type { ShimContext } from "../../src/shim/index.js";

// 🛑 BEFORE any import that resolves a state path.
process.env.CHAT_MCP_HOME = mkdtempSync(
  join(tmpdir(), "chat-mcp-peer-vendor-"),
);

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } =
  await import("@modelcontextprotocol/sdk/inMemory.js");
const { buildServer, shimContextFor } = await import("../../src/shim/index.js");
const dao = await import("../../src/storage/dao.js");

/**
 * The shim persists WHICH CLI it is running under, so the dashboard can label
 * a peer row (#482 slice 2b).
 *
 * 🛑 PERSISTED IN THE `agents` ROW, BECAUSE `whoami` CANNOT REACH A SIDEBAR.
 * `detectFramework()` already ran and already surfaced through the `whoami`
 * tool, which is an agent asking about ITSELF. A sidebar needs the value per
 * PEER, so it has to be in the row every peer read returns.
 *
 * 🛑 THE VENDOR, NOT THE FRAMEWORK NAME. `agents.json` records `claude` for a
 * declared agent and `detectFramework()` answers `claude-code`, so storing the
 * framework would label the same CLI two ways in two panels of one dashboard.
 */

function shimFor(handle: string, framework: string | null): ShimContext {
  return shimContextFor({
    handle,
    sandbox: "host",
    adapterStatus: {
      installed: true,
      framework: framework as never,
      hint: null,
    },
  });
}

test("the shim records the vendor it detected, so a peer row can be labelled", (t) => {
  const ctx = shimFor("vendor-boot", "claude-code");
  t.after(() => ctx.db.close());

  const row = dao.getAgent(ctx.db, "vendor-boot");

  assert.ok(row, "no agent row, so nothing downstream can carry a vendor");
  assert.equal(
    row.metadata.vendor,
    "claude",
    "the shim detected claude-code and stored no vendor, so every peer row reads as unknown",
  );
});

/**
 * 🛑 THIS IS THE ONE MOST LIKELY TO BE VACUOUS, SO IT CALLS `register` FOR
 * REAL. `upsertAgent` replaces `metadata_json` WHOLESALE and `register` builds
 * its payload from the CALLER's metadata without reading the row, so the field
 * the shim wrote at boot is destroyed by the agent's own next `register` call.
 * A test that only boots the shim passes with that second write-site absent.
 *
 * The window is one session long: the value is re-derived on the next shim
 * start, so the sidebar shows "(unknown)" until the agent restarts.
 */
test("🛑 an agent's own `register` call does not wipe the vendor the shim detected", async (t) => {
  const ctx = shimFor("vendor-register", "claude-code");
  t.after(() => ctx.db.close());

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "probe", version: "0" });
  const server = buildServer(ctx);
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  await client.callTool({
    name: "register",
    // Unrelated metadata, which is what an agent updating its own profile
    // sends. Naming `vendor` here would test the caller, not the shim.
    arguments: { metadata: { note: "mid-session profile update" } },
  });

  const row = dao.getAgent(ctx.db, "vendor-register");

  assert.ok(row, "no agent row after register");
  assert.equal(
    row.metadata.vendor,
    "claude",
    "register wiped the vendor, so the sidebar reads unknown for the rest of the session",
  );
  assert.equal(
    row.metadata.note,
    "mid-session profile update",
    "re-asserting the vendor must not drop what the caller sent",
  );
});

/**
 * ⚠️ `detectFramework()` RETURNS null UNDER AN UNDETECTED CLI, which is the
 * ordinary case for cursor and codex today. The row must say "I do not know"
 * rather than carry a confident wrong label.
 */
test("an undetected framework stores a null vendor, never a guess", (t) => {
  const ctx = shimFor("vendor-unknown", null);
  t.after(() => ctx.db.close());

  const row = dao.getAgent(ctx.db, "vendor-unknown");

  assert.ok(row, "no agent row for an undetected framework");
  assert.equal(
    row.metadata.vendor,
    null,
    "an undetected framework must not resolve to a vendor",
  );
});
