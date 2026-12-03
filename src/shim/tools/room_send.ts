import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as dao from "../../storage/dao.js";
import {
  MAX_BODY_BYTES,
  NotARoomMemberError,
  sendToRoom,
} from "../../messaging/room-send.js";
import type { ShimContext } from "../index.js";
import { tickBacklogSafely } from "../backlog-check.js";

export function installRoomSend(server: McpServer, ctx: ShimContext): void {
  server.registerTool(
    "room_send",
    {
      title: "Post a message to a room",
      description:
        "Post a message to a room you are a member of. Every current member (except you) gets a notify event, unless they are set to wake only on a direct mention and your post does not name them; offline members see the message on their next room_inbox call. Returns `notified`, how many members were written to, `online_members`, how many of those the bus believes are live right now, and `suppressed`, how many wanted their name and did not see it — `online_members: 0` means nobody is there to read it yet, and `notified: 0` with `suppressed` above zero means you need `#here` or a `#handle`. Body cap 64 KB.",
      inputSchema: {
        room: z
          .string()
          .describe('Room name including leading # (e.g. "#gate")'),
        body: z.string().describe("Message body (UTF-8, max 64 KB)"),
        kind: z
          .enum(["chat", "dispatch", "alert"])
          .optional()
          .describe(
            'Coordination kind. "chat" (default), "dispatch" (task hand-off), or "alert" (blocking / high-severity — surfaces in every member\'s alert lane).',
          ),
      },
    },
    async ({ room, body, kind }) => {
      dao.touchLastSeen(ctx.db, ctx.handle);

      let result;
      try {
        // advanceOwnRead: false — an agent's own post must stay out of its
        // `room_inbox`, which `roomUnread` already handles by author.
        result = sendToRoom(ctx.db, {
          from: ctx.handle,
          room,
          body,
          kind,
          advanceOwnRead: false,
        });
      } catch (e) {
        if (e instanceof NotARoomMemberError) {
          throw new Error(`Not a member of ${room}. Call room_join first.`);
        }
        throw e;
      }

      // 🛑 A ROOM POST IS A SEND, so it ticks the same check. See send.ts.
      tickBacklogSafely(ctx.db, ctx.handle, Date.now());

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              message_id: result.id,
              sent_at: result.sent_at,
              room,
              notified: result.notified,
              // 🛑 ALL THREE, AND `notified` FIRST BECAUSE IT IS THE OLDEST
              // NAME. `online_members` answers "is anyone there to read this";
              // `suppressed` answers "why did nobody get a wake", which is the
              // only reading of `notified: 0` that is not a failure.
              online_members: result.online_members,
              suppressed: result.suppressed,
            }),
          },
        ],
      };
    },
  );
}
