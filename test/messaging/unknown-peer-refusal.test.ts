import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import type { ShimContext } from "../../src/shim/index.js";

// 🛑 BEFORE any import that resolves a state path.
process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "chat-mcp-peerref-"));

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } =
  await import("@modelcontextprotocol/sdk/inMemory.js");
const { openDb } = await import("../../src/storage/db.js");
const { NotifyBus } = await import("../../src/notify/bus.js");
const { buildServer } = await import("../../src/shim/index.js");
const { runSend } = await import("../../src/oneshot/send.js");
const dao = await import("../../src/storage/dao.js");

/**
 * The refusal an operator gets for a handle nothing is registered under, on
 * both send surfaces.
 *
 * ⚠️ THIS FILE WAS #297, AND #297 IS GONE WITH THE SUFFIX. A supervised child
 * registered as `<handle>-agent` while its supervisor bound `<handle>`, so a
 * send to the name the operator typed was refused word-for-word as if the agent
 * were dead — and the refusal had to name the sibling it found. One handle per
 * agent (#482) removes the two names, so there is no sibling to name.
 *
 * 🛑 THE SIBLING HINT IS NOW A REGRESSION. The last test is its deletion guard.
 */

const SUPERVISOR = "peerref-super";

function contextFor(handle: string): ShimContext {
  return {
    handle,
    sandbox: "host",
    session_id: randomUUID(),
    db: openDb(),
    notify: new NotifyBus(handle),
    adapterStatus: { installed: true, framework: null, hint: null },
  };
}

/** The tool's thrown reason, as an agent reads it. */
async function sendToolRefusal(to: string): Promise<string> {
  const ctx = contextFor(`pr-${process.pid}-${randomUUID().slice(0, 8)}`);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "probe", version: "0" });
  const server = buildServer(ctx);
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

  const result = (await client.callTool({
    name: "send",
    arguments: { to, body: "hi" },
  })) as { isError?: boolean; content: { type: string; text: string }[] };

  await client.close();
  await server.close();
  ctx.db.close();

  assert.equal(result.isError, true, `send to ${to} must still be REFUSED`);
  const text = result.content[0]?.text;
  assert.ok(text, "the refusal must carry text content");

  return text;
}

/** `runSend`'s thrown reason, as an operator reads it. */
async function oneshotRefusal(to: string): Promise<string> {
  const err = await runSend({ to, body: "hi", from: "peerref-operator" }).then(
    () => null,
    (e: unknown) => e as Error,
  );
  assert.ok(err, `chat-mcp send ${to} must still be REFUSED`);

  return err.message;
}

/**
 * 🛑 BOTH SURFACES, because a fix on one leaves the other saying nothing and
 * the operator surface is the one the smoke recipe uses.
 */
test("🚨 BOTH surfaces refuse an unknown handle with their own next step", async () => {
  const text = await sendToolRefusal("peerref-nobody");

  assert.match(text, /Unknown peer: peerref-nobody/);
  assert.match(text, /Call list_agents/, "the tool's own next step is gone");

  const message = await oneshotRefusal("peerref-nobody");

  assert.match(message, /Unknown peer: peerref-nobody/);
  assert.match(message, /chat-mcp list --all/, "the CLI's next step is gone");
});

/**
 * 🛑 THE ROOM BRANCH STILL WINS. A `#room` is never an agent row, and
 * `room-target-refusal.test.ts` pins the sentence a room must get.
 */
test("🚨 a #room target keeps the room advice, not a peer refusal", async () => {
  const text = await sendToolRefusal("#mcp");

  assert.match(text, /room_send/);
  assert.doesNotMatch(text, /Unknown peer/);

  const message = await oneshotRefusal("#mcp");

  assert.match(message, /\/join/);
  assert.doesNotMatch(message, /Unknown peer/);
});

/**
 * 🚨 THE DELETION GUARD FOR #482. An `<x>-agent` row must buy the sender
 * NOTHING when they send to `<x>`.
 *
 * 🛑 THE FIXTURE IS THE OLD WORLD EXACTLY: a row under the derived name and
 * nothing under the bare one. If any sibling lookup comes back, this fails.
 * ⚠️ It is also the paired control for the test above — that one proves the
 * plain refusal appears, this one proves nothing is ever appended to it.
 */
test("🚨 an `<x>-agent` row buys a send to `<x>` no hint at all", async () => {
  const derived = `${SUPERVISOR}-agent`;
  const db = openDb();

  try {
    dao.upsertAgent(db, {
      handle: derived,
      pid: process.pid,
      session_id: randomUUID(),
    });
    assert.ok(dao.getAgent(db, derived), "the fixture failed to register");
    assert.equal(
      dao.getAgent(db, SUPERVISOR),
      null,
      "the fixture must leave the BARE handle unregistered",
    );
  } finally {
    db.close();
  }

  for (const refusal of [
    await sendToolRefusal(SUPERVISOR),
    await oneshotRefusal(SUPERVISOR),
  ]) {
    assert.match(refusal, /Unknown peer: peerref-super/);
    assert.doesNotMatch(refusal, /IS registered/);
    assert.doesNotMatch(refusal, /supervisor you started it with/);
    assert.doesNotMatch(refusal, /peerref-super-agent/);
  }
});
