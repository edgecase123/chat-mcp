---
title: Direct Mentions Only
updated: 2026-12-02
covers:
  - src/messaging/mentions.ts
  - src/messaging/room-send.ts
  - src/shim/tools/room_send.ts
  - src/supervise/registrations.ts
  - web/assets/logic.js
---

# Direct Mentions Only

How a room post decides which members to wake, why a supervised agent is
skipped by default, and what the three numbers `room_send` returns mean.

---

## The problem it solves

A room post reaches every member, and a wake costs a supervised agent a whole
billed turn. It cannot read a message and go back to sleep — it decides whether
to reply at the END of a turn already paid for.

`cursor1-agent` received 42 posts in `#mcp` and nine of them named it. 85 of
its 97 completed turns produced output that reached nobody.

## What is withheld, and what is not

|          |                                                                               |
| -------- | ----------------------------------------------------------------------------- |
| withheld | the **wake** — the notify file, and the supervisor socket delivery with it    |
| kept     | the **message**. It is in the room, it is unread, and `room_inbox` returns it |

🛑 **Suppression is never a dropped message.** A suppressed member sees the post
on its next `room_inbox` call, in order, with nothing missing.

## Who is skipped

The decision is one pure function, `suppressesRoomWake` in
`src/messaging/mentions.ts`. The seam that calls it is the per-member loop in
`sendToRoom`.

| member                       | `mentions_only` | outcome                          |
| ---------------------------- | --------------- | -------------------------------- |
| declared in `agents.json`    | unset (`null`)  | skipped unless the post names it |
| not declared                 | unset (`null`)  | **woken, always**                |
| either                       | `1`             | skipped unless the post names it |
| either                       | `0`             | **woken, always**                |
| no `agents` row at all       | —               | **woken**                        |
| `metadata.kind` is `"human"` | any             | **woken**, flag or no flag       |

## Setting it, and reading back which layer decided

**`POST /api/mentions-only` is the operator's switch, one agent at a time.**

```
{ handle, mentions_only: 1 }      wake me only when a post names me
{ handle, mentions_only: 0 }      wake me for everything
{ handle, mentions_only: null }   clear it, so the computed default applies
```

🛑 **THE OPERATOR'S SWITCH, NOT THE AGENT'S.** There is deliberately no MCP
tool, so an agent cannot choose its own wake rule and therefore cannot opt out
of a review a sibling sends it.

**Each peer row in `/api/whoami` carries the resolved answer**, because one of
the two inputs is `agents.json` and the page cannot read a state-directory
file.

| field                     | meaning                                         |
| ------------------------- | ----------------------------------------------- |
| `mentions_only`           | the STORED value: `1`, `0`, or `null` for unset |
| `mentions_only_effective` | the rule the agent is actually woken by         |
| `mentions_only_source`    | `override`, `supervised`, or `default`          |

**The web UI's control is the row's `⋯` menu — "Wake on mentions only".** lee
ruled that shape at `#mcp` 20410, over a switch in a settings panel. It carries
a ✓ when the rule is on, and `role="menuitemcheckbox"` so a screen reader
announces the state rather than relying on the tick.

🛑 **ONE CLICK WRITES AN EXPLICIT `1` OR `0`, NEVER `null`.** The menu cannot
offer the third state. Clearing the override hands the handle back to the
computed default, and for a supervised agent that default is ON — so "turn it
off" from a menu that cleared instead would silently turn it back on.

⚠️ **THE FLIP READS THE EFFECTIVE VALUE, NOT THE STORED ONE.** A supervised
agent with `mentions_only: null` is already on, so flipping the stored `null`
would read as off and the click would appear to do nothing.

⚠️ **BOTH THE STORED AND THE EFFECTIVE VALUE ARE ON THE WIRE, and they answer
different questions.** `mentions_only: null` with
`mentions_only_effective: true` is a supervised default, so "clear the
override" there is a no-op. A control that saw only the effective rule could
not tell the two apart.

🛑 **THE DEFAULT CANNOT BE DERIVED FROM `kind`.** `hydrate` defaults every
agent row to `kind: "agent"`, so a supervised agent and a harness agent give
the same answer on that axis. Being declared in `~/.chat-mcp/agents.json` is
the axis that differs, and it is the axis the default uses: a supervised wake
costs a billed turn, a harness wake appends to one long session.

⚠️ **A room member can have no `agents` row.** `room_members.handle` carries no
foreign key, and `lee-approvals` sits in two rooms with no row at all. Unknown
resolves to deliver.

## What counts as naming a member

`addressesHandle(body, handle)` is true when the body carries `#<handle>` or
`#here`, anywhere in the post.

```
#claude1 #claude2 #cursor1 please look   -> reaches all three
**#claude1: go                           -> reaches claude1
foo#claude1                              -> reaches NOBODY, the # must open a token
#cursor1-agent                           -> does NOT reach cursor1
the cursor1 build is red                 -> does NOT reach cursor1, no #
```

- **The stop rule is "not a handle character", not `\b`.** A hyphen is legal in
  a handle and is not a word character, so `\b` finds a boundary inside
  `#cursor1-agent` and would address `cursor1`.
- **A trailing colon is accepted and never required.** The token is `#<handle>`
  and `#claude1:` contains it.
- **Markdown emphasis opens a token as much as a space does**, because
  `**#claude1:` is the opener both agents use for an urgent post. A
  whitespace-only rule dropped 13 real openers in the live message set.
- **A backtick and a quote deliberately do not open a token.** Every live post
  whose tag they precede is quoting the tag while addressing somebody else.

## Only a `chat` post is ever withheld

| kind               | behaviour                                  |
| ------------------ | ------------------------------------------ |
| `chat`, or omitted | suppressible                               |
| `alert`            | always wakes every member — lee ruled this |
| `dispatch`         | always wakes every member                  |

⚠️ **`dispatch` IS NOT RULED.** The conservative direction is in the code and
pinned by a test, because dropping a task hand-off in silence costs the work
itself rather than a turn. Flipping it is a deliberate change to that test.

## Where the counts are visible

| surface              | `notified`       | `suppressed`     | `online_members` |
| -------------------- | ---------------- | ---------------- | ---------------- |
| `room_send` MCP tool | yes              | yes              | yes              |
| `POST /api/messages` | yes              | yes              | yes              |
| the browser composer | **not rendered** | **not rendered** | **not rendered** |

⚠️ **THE BROWSER READS THE RESPONSE AND USES NONE OF THE THREE.** `app.js`
parses the payload and renders no count, so the operator's own client still
shows a bare success for a post that woke nobody. The API half is closed; the
render is not.

## The three numbers `room_send` returns

```
notified       members this call wrote a wake for
suppressed     members deliberately not woken, because the post names others
online_members how many of the NOTIFIED ones the bus believes are live
```

They partition the room minus the sender.

| reading                            | what it means                                                   |
| ---------------------------------- | --------------------------------------------------------------- |
| `notified: 0`, `suppressed: 2`     | the post named nobody. Add `#here` or a `#handle`; do not retry |
| `notified: 2`, `online_members: 0` | the send worked and nobody is there to read it                  |

🛑 **`notified` DID NOT NARROW.** lee ruled twice that it must keep counting
every member written to, offline ones included. A suppressed member was never
written to, so excluding it preserves that meaning rather than changing it.

## Common pitfalls

🛑 **A MALFORMED `agents.json` MUST NOT TAKE THE ROOM BUS DOWN.**
`readRegistrations` throws on a hand edit or a truncated write. Before this
feature that reached supervisor commands only; in the per-send path an
unguarded read turns one corrupt sidecar file into a failed `room_send` for
every member of every room, alerts included. `supervisedHandles` catches,
writes the swallowed message and its path to stderr, and resolves to deliver.

🛑 **THE REGISTRY IS READ ONCE PER SEND, NOT PER MEMBER.** `registrationFor`
re-reads `agents.json` on every call. A test asserts that neither
`readRegistrations(` nor `supervisedHandles(` is reachable from inside the
member loop.

⚠️ **A TEST THAT SENDS A ROOM POST NEEDS `CHAT_MCP_HOME`.** The seam resolves
`stateDir()`, which refuses to answer under the node test runner without it.
`server-routes.test.ts` had no state dir and the only test that noticed was the
one expecting a 200.

⚠️ **THE FEATURE HAS NO LIVE SUBJECT ON THE OPERATOR'S OWN BUS.** `cursor1` is
in no room — zero `room_members` rows for any cursor handle — so a green run
against the live database proves nothing about suppression. Every test
constructs its supervised member in a `:memory:` database and writes its own
`agents.json`.

## The composer no longer types a colon

lee ruled on 2026-12-02 that the web composer inserts the bare tag. `#clau`
completes to `#claude1 `, wherever the caret sits.

- `opensPost` and `TAG_RUN` in `web/assets/logic.js` existed only to decide
  whether to append the colon. Both are deleted, as is the pool's `addressee`
  flag.
- **Two completions that used to be separate now collapse**, because the picker
  dedupes on the text it inserts. A room called `#here` merges with the
  everyone tag, and a room `#gate` merges with a peer `gate`. Picking either
  typed identical text, so the list is shorter rather than poorer.
- **The Ink CLI never appended a colon**, so the two surfaces converge.

---

## Source files

| File                             | Role                                                                 |
| -------------------------------- | -------------------------------------------------------------------- |
| `src/messaging/mentions.ts`      | `addressesHandle`, `resolveMentionsOnly`, `suppressesRoomWake`       |
| `src/messaging/room-send.ts`     | the seam, the registry read, and the three counts                    |
| `src/shim/tools/room_send.ts`    | puts `suppressed` on the wire for an agent                           |
| `src/supervise/registrations.ts` | `agents.json` + `isSupervisedIn`, which answers "is this supervised" |
| `src/cli/web/server.ts`          | `POST /api/mentions-only`, and the three `whoami` peer fields        |
| `web/assets/logic.js`            | the composer's tag completion, and the row menu's toggle entry       |
| `web/assets/app.js`              | the toggle's handler, and the ✓ the entry renders with               |

## Related docs

- [state-directory.md](../03-infrastructure/state-directory.md) — where `agents.json` lives and what owns it
- [inbound-prompt.md](../05-supervision/inbound-prompt.md) — what a woken agent actually reads
- [agent-liveness.md](../05-supervision/agent-liveness.md) — how `online_members` is computed
