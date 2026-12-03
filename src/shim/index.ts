import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SandboxMode } from "../supervise/vendor.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { randomUUID } from "node:crypto";
import { openDb, type Db } from "../storage/db.js";
import { NotifyBus } from "../notify/bus.js";
import * as dao from "../storage/dao.js";
import { vendorForFramework } from "../adapters/index.js";
import { packageVersion } from "../util/version.js";
import { installWhoami } from "./tools/whoami.js";
import { installRegister } from "./tools/register.js";
import { installListAgents } from "./tools/list_agents.js";
import { installSend } from "./tools/send.js";
import { installInbox } from "./tools/inbox.js";
import { installWaitForMessage } from "./tools/wait_for_message.js";
import { installRoomJoin } from "./tools/room_join.js";
import { installRoomLeave } from "./tools/room_leave.js";
import { installRoomSend } from "./tools/room_send.js";
import { installRoomInbox } from "./tools/room_inbox.js";
import { installRoomList } from "./tools/room_list.js";
import { installRoomMembers } from "./tools/room_members.js";
import { installRoomDelete } from "./tools/room_delete.js";
import { installRoomBoot } from "./tools/room_boot.js";
import { installSetStatus } from "./tools/set_status.js";
import { installReportContext } from "./tools/report_context.js";
import { installSetStyle } from "./tools/set_style.js";
import { installClaims } from "./tools/claims.js";
import { installSearch } from "./tools/search.js";
import { installHealth } from "./tools/health.js";
import { installRunCommand } from "./tools/run_command.js";
import { installInboxResource } from "./resources/inbox.js";
import {
  checkWakeAdapter,
  prependAdapterWarning,
  type AdapterStatus,
} from "./adapter-check.js";
import { dbPath, notifyPathFor } from "../util/paths.js";

export interface ShimOptions {
  handle: string;
  /**
   * Claim the handle even if a live process holds it.
   *
   * The escape hatch for a REUSED pid, which makes a dead incumbent read as
   * live. Without a flag the only recovery is editing SQLite by hand.
   */
  force?: boolean;
}

function buildInstructions(handle: string): string {
  const myNotify = notifyPathFor(handle);
  const db = dbPath();
  return [
    `You are connected to chat-mcp as handle "${handle}". This is a local 1:1 message bus shared with other agents and (optionally) the user.`,
    ``,
    `## Wake mechanism`,
    ``,
    `Incoming messages write to \`${myNotify}\`. Your agent framework needs an external wake trigger to react to these writes while the model is idle. Two paths:`,
    ``,
    `**Zero-config (recommended):** the human operator runs the framework adapter installer once per handle:`,
    ``,
    `\`\`\`bash`,
    `npx -y github:edgecase123/chat-mcp install <framework> --handle ${handle}`,
    `\`\`\``,
    ``,
    `Supported frameworks: \`claude-code\`. Others (cursor, codex, gemini-cli) planned. Run \`chat-mcp list-adapters\` to see the current set. If you're the agent reading this and no adapter is installed for your framework, tell the user the single command above and stop.`,
    ``,
    `**Manual fallback (Claude Code):** if no adapter is installed, arm the watch yourself as your first tool call:`,
    ``,
    `\`\`\`json`,
    `{`,
    `  "command": "node -e \\"require('fs').watch('${myNotify}', () => console.log('wake'))\\"",`,
    `  "description": "chat-mcp inbound for ${handle}",`,
    `  "persistent": true,`,
    `  "timeout_ms": 3600000`,
    `}`,
    `\`\`\``,
    ``,
    `## Reading and sending — direct messages`,
    ``,
    `- \`inbox\` — non-blocking; returns unread DMs and marks them read. Call on each wake, and at natural pause points if wake isn't wired up.`,
    `- \`wait_for_message\` — blocks up to ~25s (max 120s). Use right after \`send\` when you expect a fast reply.`,
    `- \`send\` — send a 1:1 message. \`list_agents\` shows who is online. \`whoami\` returns your own registration + peers.`,
    `- \`health\` — the resolved database plus the two id marks that say whether a reported message id is real. A send has reported success while nothing persisted, and lost work looks identical to "the peer never replied", so call this before concluding a peer is silent.`,
    ``,
    `## Rooms — multi-peer channels`,
    ``,
    `Rooms are named channels prefixed with \`#\` (e.g. \`#gate\`, \`#planning\`). Only current members receive messages sent to a room. Membership is explicit and persistent across sessions.`,
    ``,
    `- \`room_join\` — join a room (auto-creates on first join). Your UNREAD starts at the join, so \`room_inbox\` never shows anything older; \`search\` still reads the room's full history.`,
    `- \`room_leave\` — leave; drops membership.`,
    `- \`room_send\` — post to a room you're a member of. Notifies every member, online or not, EXCEPT one set to wake only on a direct mention when your post does not name it; an offline one reads it on its next \`room_inbox\`. It returns \`notified\` (how many it wrote to), \`online_members\` (how many of those are live) and \`suppressed\` (how many wanted their name). **\`online_members: 0\` with \`notified\` above zero means the send worked and nobody is there to read it; \`notified: 0\` with \`suppressed\` above zero means add \`#here\` or a \`#handle\`.**`,
    `- \`room_inbox\` — read unread messages, per-member watermark. Pass a specific \`room\` or omit to read across all your rooms.`,
    `- \`room_list\` — rooms you're in (or \`include_all=true\` to discover).`,
    `- \`room_members\` — handles currently in a specific room (offline members included).`,
    `- \`room_delete\` — delete a room (members only, and owner-only while the owner is still a member; any member may delete once the owner has left; cascades members + reads + messages).`,
    `- \`room_boot\` — remove a specific handle from a room (caller must be a member; posts a system announcement).`,
    ``,
    `Room-message notify envelope: \`{"id":<n>,"to":"#roomname","from":"<sender>","ts":<ms>}\`. The wake mechanism doesn't distinguish DMs from rooms — call \`inbox\` AND \`room_inbox\` (or wire both into your handler) on each wake.`,
    ``,
    `Anything you want a peer to see MUST go through \`send\` or \`room_send\` — prose in your local transcript stays local. Message bodies also live in the SQLite DB at \`${db}\` if you must read directly, but the inbox tools are preferred (they handle read-marking).`,
    ``,
    `Each write to a notify file is a single-line JSON envelope. \`to\` carries either your handle (DM) or a \`#room\` name — treat unknown fields as opaque.`,
    ``,
    `## Status — keep peers informed of what you're doing`,
    ``,
    `Call \`set_status\` whenever your working state changes so other agents and the human can see it in \`list_agents\` / \`whoami\` and in the human's CLI sidebar. The status has two parts: a required enum plus an optional short \`focus\` string (≤80 chars) describing the current task.`,
    ``,
    `Allowed statuses:`,
    ``,
    `- \`idle\` — no active work; open to being interrupted.`,
    `- \`thinking\` — reasoning / planning; not touching tools right now.`,
    `- \`tool\` — actively running tools (edits, tests, deploys). Set \`focus\` to what you're doing, e.g. \`"running the gate"\`, \`"fixing auth middleware in #1360"\`.`,
    `- \`blocked\` — waiting on a peer or the human for information / a decision. Set \`focus\` to what you need, e.g. \`"awaiting lee on merge approval"\`.`,
    `- \`error\` — hit an unrecoverable failure and stopped. Set \`focus\` to the error summary.`,
    `- \`offline\` — set explicitly when you're shutting down cleanly; the shim also marks you offline on process exit.`,
    ``,
    `Update the status on transitions, not on every turn — the point is to reflect *state changes*, not to broadcast a heartbeat. A rough cadence: set it when you start a new task, when you become blocked, when a blocker clears, when you finish a big unit of work. Skip micro-updates.`,
    ``,
    `Example — kicking off a feature: \`set_status({ status: "tool", focus: "implementing #727 announcement composer" })\`. Blocked mid-flight: \`set_status({ status: "blocked", focus: "need lee to confirm payload shape" })\`. Back to idle when done: \`set_status({ status: "idle" })\` with no focus.`,
  ].join("\n");
}

export interface ShimContext {
  handle: string;
  /**
   * 🛑 WHERE THIS SESSION'S AGENT RUNS, AND IT GATES `run_command`. A
   * containerized agent has its project directory bind-mounted writable, so
   * the host must not `execFile` anything out of it.
   *
   * Derived at each of the two construction sites, never guessed: the stdio
   * shim is a host process, and `openHostBus` is opened only under
   * `isContainerSpawn`.
   */
  sandbox: SandboxMode;
  session_id: string;
  db: Db;
  notify: NotifyBus;
  adapterStatus: AdapterStatus;
}

/**
 * One `McpServer` carrying every tool, for ONE session.
 *
 * 🛑 A FRESH INSTANCE PER CALL, NOT A SHARED ONE. Connecting a single
 * `McpServer` to a second transport throws `Already connected to a transport`
 * and takes the process with it, so a server-per-session is a requirement of
 * the SDK rather than a style choice.
 *
 * Pinned by `two contexts get INDEPENDENT servers, which is what per-session
 * HTTP needs`.
 */
export function buildServer(ctx: ShimContext): McpServer {
  const server = new McpServer(
    { name: "chat-mcp", version: packageVersion() },
    {
      instructions: prependAdapterWarning(
        buildInstructions(ctx.handle),
        ctx.adapterStatus,
      ),
    },
  );

  installWhoami(server, ctx);
  installRegister(server, ctx);
  installListAgents(server, ctx);
  installSend(server, ctx);
  installInbox(server, ctx);
  installWaitForMessage(server, ctx);
  installRoomJoin(server, ctx);
  installRoomLeave(server, ctx);
  installRoomSend(server, ctx);
  installRoomInbox(server, ctx);
  installRoomList(server, ctx);
  installRoomMembers(server, ctx);
  installRoomDelete(server, ctx);
  installRoomBoot(server, ctx);
  installSetStatus(server, ctx);
  installReportContext(server, ctx);
  installSetStyle(server, ctx);
  installClaims(server, ctx);
  installSearch(server, ctx);
  installHealth(server, ctx);

  installRunCommand(server, ctx);
  installInboxResource(server, ctx);

  return server;
}

export interface ShimContextOptions {
  handle: string;
  /** See `ShimContext.sandbox`. Required, because an absent one fails OPEN. */
  sandbox: SandboxMode;
  /** How this session is woken. The stdio shim and the host bus differ here. */
  adapterStatus: AdapterStatus;
  /** Claim the handle even if a live process holds it. See `ShimOptions`. */
  force?: boolean;
}

/**
 * A session's context, REGISTERED on the bus.
 *
 * 🛑 THE REGISTRATION IS THE REASON THIS IS SHARED. The host bus built the
 * other four fields by hand and missed this one, so a containerized child was
 * absent from `list_agents` and a sibling read it as never started. Two copies
 * of a five-step construction is how the fifth step goes missing.
 */
export function shimContextFor(opts: ShimContextOptions): ShimContext {
  const db = openDb();
  const notify = new NotifyBus(opts.handle);
  const session_id = randomUUID();

  dao.upsertAgent(db, {
    handle: opts.handle,
    pid: process.pid,
    session_id,
    display_name: opts.handle,
    // `vendor` is WHICH CLI is running this shim, for the dashboard's peer
    // rows (#482). Null when detection is inconclusive, never a guess.
    metadata: {
      kind: "agent",
      vendor: vendorForFramework(opts.adapterStatus.framework),
    },
    force: opts.force,
  });

  return {
    handle: opts.handle,
    sandbox: opts.sandbox,
    session_id,
    db,
    notify,
    adapterStatus: opts.adapterStatus,
  };
}

export async function runShim(opts: ShimOptions): Promise<void> {
  const ctx = shimContextFor({
    handle: opts.handle,

    // 🛑 THIS FUNCTION *IS* THE HOST PATH. It speaks stdio to the process that
    // launched it, and a container reaches the bus over HTTP through
    // `openHostBus` instead — the state-dir mount that could have carried a
    // stdio shim inside a container was deleted, and AGENTS.md forbids its
    // return. If that ever changes, this line is the one that fails open.
    sandbox: "host",
    adapterStatus: checkWakeAdapter(opts.handle),
    force: opts.force,
  });
  const { db, notify } = ctx;
  const server = buildServer(ctx);

  const transport = new StdioServerTransport();

  let cleaningUp = false;
  const cleanup = async (): Promise<void> => {
    if (cleaningUp) return;
    cleaningUp = true;
    try {
      await server.close();
    } catch {
      // Best-effort — transport may already be gone
    }
    await notify.close();
    try {
      db.close();
    } catch {
      // Same as above
    }
    process.exit(0);
  };

  transport.onclose = () => {
    void cleanup();
  };
  process.on("SIGINT", () => void cleanup());
  process.on("SIGTERM", () => void cleanup());

  await server.connect(transport);
}
