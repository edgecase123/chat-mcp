import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 🛑 BEFORE any import that resolves a state path. See replace-child.test.ts.
process.env.CHAT_MCP_HOME = mkdtempSync(join(tmpdir(), "chat-mcp-oneh-"));

const { migrate } = await import("../../src/storage/db.js");
const { startSupervisor } = await import("../../src/supervise/index.js");
const dao = await import("../../src/storage/dao.js");
import type { AgentChild, SpawnOptions } from "../../src/supervise/child.js";
import { supervisorOptions } from "../support/supervisor-options.js";

/**
 * #482 — a supervised agent keeps the handle it was created with.
 *
 * 🛑 THE SUFFIX IS GONE AND THIS IS THE TEST THAT HOLDS IT GONE. `grant.handle`
 * used to be `<handle>-agent`, which gave one agent two names and made a
 * stopped child surface in the sidebar as a peer nobody could reach.
 */

const noopChild = (): AgentChild => ({
  reportsUsage: false,
  reportsContext: true,
  send: () => undefined,
  onTurnEnd: () => undefined,
  onContext: () => undefined,
  onUsage: () => undefined,
  onDenial: () => undefined,
  onToolCall: () => undefined,
  onSession: (cb) => cb("sess"),
  onEvent: () => undefined,
  onStderr: () => undefined,
  onExit: () => undefined,
  kill: () => undefined,
});

function liveDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);

  return db;
}

test("🚨 the child's bus handle IS the supervisor's handle, not a derived one", async () => {
  const db = liveDb();
  const handle = `oneh-${process.pid}`;
  let seen: SpawnOptions | null = null;

  const sup = await startSupervisor(
    supervisorOptions({
      handle,
      db,
      extraDirs: [process.cwd()],
      spawnChild: (opts: SpawnOptions): AgentChild => {
        seen = opts;

        return noopChild();
      },
      log: () => undefined,
    }),
  );

  try {
    assert.notEqual(seen, null, "the supervisor never spawned a child");
    const opts = seen as unknown as SpawnOptions;

    assert.equal(
      opts.grant?.handle,
      handle,
      "the child must register under the handle the operator typed",
    );
    assert.equal(
      opts.supervisorHandle,
      handle,
      "supervisorHandle and grant.handle are now ONE name, so a driver's " +
        "per-handle lookup and the bus agree",
    );
  } finally {
    await sup.stop();
  }

  db.close();
});

/**
 * ⚠️ THE PAIRED CONTROL FOR THE #35 FEAR THE SUFFIX EXISTED TO ANSWER.
 *
 * Sharing one name is only safe because ONE of the pair claims the bus handle.
 * `upsertAgent` has no call site under `src/supervise/`, so the supervisor
 * never registers and the child's own shim is the sole claimant. If a
 * supervisor ever starts registering, this fails and #35 is live again.
 */
test("🚨 starting a supervisor claims NO bus row, so the child is the sole claimant", async () => {
  const db = liveDb();
  const handle = `oneh-solo-${process.pid}`;

  const sup = await startSupervisor(
    supervisorOptions({
      handle,
      db,
      extraDirs: [process.cwd()],
      spawnChild: () => noopChild(),
      log: () => undefined,
    }),
  );

  try {
    assert.equal(
      dao.getAgent(db, handle),
      null,
      "the supervisor registered the shared handle, which races the child",
    );
  } finally {
    await sup.stop();
  }

  assert.equal(
    dao.getAgent(db, handle),
    null,
    "stopping must not leave a row either",
  );
  db.close();
});
