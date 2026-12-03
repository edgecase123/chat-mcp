import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrate, SCHEMA_VERSION } from "../../src/storage/db.js";
import * as dao from "../../src/storage/dao.js";

/**
 * The per-agent `Direct Mentions Only` preference (#481).
 *
 * 🛑 A COLUMN, NOT `metadata_json`. Five writers replace that column
 * wholesale without reading the row first, so an operator's choice stored
 * there is destroyed by the agent's own next register call. That hazard is
 * named in `src/supervise/registrations.ts`'s own docblock.
 */

function agent(handle = "me"): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  dao.upsertAgent(db, {
    handle,
    pid: 1,
    session_id: handle,
    display_name: handle,
    metadata: {},
  });

  return db;
}

/**
 * 🛑 NULL MEANS UNSET, AND UNSET IS NOT `false`. The default differs per agent
 * — ON for a supervised one, OFF for a harness agent — so a column default
 * would make an operator's explicit OFF indistinguishable from never asked.
 */
test("🚨 a fresh agent has expressed no preference", () => {
  const db = agent();
  try {
    assert.equal(dao.getAgent(db, "me")?.mentions_only, null);
  } finally {
    db.close();
  }
});

test("🚨 the preference round-trips both ways, and clears back to null", () => {
  const db = agent();
  try {
    dao.setAgentMentionsOnly(db, "me", 1);
    assert.equal(dao.getAgent(db, "me")?.mentions_only, 1);

    dao.setAgentMentionsOnly(db, "me", 0);
    assert.equal(dao.getAgent(db, "me")?.mentions_only, 0);

    // The clear is what hands the agent back to its default.
    dao.setAgentMentionsOnly(db, "me", null);
    assert.equal(dao.getAgent(db, "me")?.mentions_only, null);
  } finally {
    db.close();
  }
});

test("🚨 writing an unknown handle changes nothing and says so", () => {
  const db = agent();
  try {
    assert.equal(dao.setAgentMentionsOnly(db, "nobody", 1), false);
    assert.equal(dao.setAgentMentionsOnly(db, "me", 1), true);
  } finally {
    db.close();
  }
});

/**
 * ⚠️ IT MUST NOT SHARE A COLUMN WITH `can_reply`. Both are per-agent delivery
 * switches and a reader could reasonably fold them together, but `can_reply`
 * is the supervisor's observation and this is the operator's choice. One
 * overwriting the other is silent.
 */
test("🚨 the preference and can_reply are separate columns", () => {
  const db = agent();
  try {
    dao.setAgentCanReply(db, "me", 0);
    dao.setAgentMentionsOnly(db, "me", 1);

    const me = dao.getAgent(db, "me");
    assert.equal(me?.can_reply, 0);
    assert.equal(me?.mentions_only, 1);
  } finally {
    db.close();
  }
});

/**
 * 🛑 A FLOOR AND AN EFFECT, NEVER AN EQUALITY. Pinning `SCHEMA_VERSION === 19`
 * would break on the next unrelated migration. The floor makes DELETING this
 * migration loud; the column check is what proves it ran.
 */
test("🚨 the migration that adds the column ran, and is not deleted", () => {
  assert.ok(
    SCHEMA_VERSION >= 19,
    `the schema went BACKWARDS to ${SCHEMA_VERSION}; migration 19 adds agents.mentions_only`,
  );

  const d = agent();
  try {
    const cols = (
      d.prepare(`PRAGMA table_info(agents)`).all() as unknown as {
        name: string;
      }[]
    ).map((c) => c.name);
    assert.ok(cols.includes("mentions_only"), cols.join(", "));
  } finally {
    d.close();
  }
});
