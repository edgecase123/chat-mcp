---
title: Which CLI a peer is running
updated: 2026-12-02
covers:
  - src/shim/index.ts
  - src/shim/tools/register.ts
  - src/adapters/index.ts
  - src/cli/web/server.ts
  - web/assets/logic.js
  - web/assets/app.js
---

# Which CLI a peer is running

Every row in the dashboard's **Peers** sidebar carries the vendor that peer
runs — `claude`, `cursor`, or `(unknown)`. This page says where that value
comes from, which of its two sources wins, and why the unknown case is a third
answer rather than a default.

---

## The two sources, and the one that wins

| source                 | who sets it                                    | reaches the row as  |
| ---------------------- | ---------------------------------------------- | ------------------- |
| `agents.json`          | an operator TYPED it when registering a handle | the declared vendor |
| `agents.metadata_json` | the shim DETECTED it at boot                   | the detected vendor |

**The declared value wins.** A statement outranks an inference, and detection
winning would relabel a registration the operator can still read in the
Registrations panel — the same agent named two ways in two panels of one
dashboard.

`vendorOf` in `src/cli/web/server.ts` resolves the pair, server-side, for the
reason `reportsContextOf` beside it does: `agents.json` lives under
`stateDir()` and the browser cannot read it.

## The detected value is a VENDOR, not a framework name

`detectFramework()` answers `claude-code`, which is an **adapter installer**
name. `agents.json` records `claude`, which is a **vendor**. The shim maps the
first to the second through `vendorForFramework` before it stores anything, so
one vocabulary reaches both panels.

The registry already holds that pair — `Adapter.name` is the framework and
`Adapter.vendor` is the CLI — so the mapping invents no second source of truth.

## The shim writes it TWICE, and the second write is not redundant

```
src/shim/index.ts            at boot, beside kind: "agent"
src/shim/tools/register.ts   again, on every `register` call
```

🛑 **Dropping the second write is a silent, session-long wrong answer.**
`upsertAgent` replaces `metadata_json` wholesale and `register` builds its
payload from the caller's metadata without reading the row, so the agent's own
next profile update destroys what the shim wrote at boot. The value is
re-derived on the next shim start, so the sidebar reads `(unknown)` until that
agent restarts.

⚠️ **`register` OVERWRITES a caller-supplied `vendor` rather than defaulting
it.** The shim is the only authority here; a caller naming its own vendor would
be self-declaring one.

## Both payloads carry it, because one agent owns two rows

A supervised agent appears in the **Peers** sidebar _and_ in the **Agents**
section — lee ruled in #482 that it gets a row in both. So the field is on both
payloads:

| payload            | handler            | the row it feeds   |
| ------------------ | ------------------ | ------------------ |
| `/api/whoami`      | `handleWhoami`     | the Peers sidebar  |
| `/api/agents/live` | `handleLiveAgents` | the Agents section |

🛑 **On `/api/whoami` alone, one of that agent's two rows carries a chip and the
other carries nothing.** That is the divergence lee's ruling of 2026-11-21
forbids — _"i'd like the dockerized agents to look like other agents like
yourselves look in the web ui"_. `reports_context` is on both payloads for the
same reason.

On `/api/agents/live` it sits under `child`, because the **detected** half lives
on the child's own agent row. The declared half resolves the same either way:
that row is looked up by the supervisor's handle, which is the key
`agents.json` uses.

⚠️ **A childless supervisor reports `null`**, because the detected half lives on
the child's agent row and there is no such row to read.

That `null` is **not** what suppresses the chip — `vendorDisplay(null)` returns
`(unknown)`. A childless row shows no chip because `app.js` renders it through
the `agent__head` branch, which never calls `sidebarItem`.

## Why `(unknown)` is a real answer

`detectFramework()` reads one environment variable, `CLAUDECODE`, so it answers
`claude-code` or nothing. Cursor and codex peers with no registration therefore
have no vendor from either source, and that is the ordinary case today — not an
anomaly. A confident wrong label is worse than an admitted gap, so the row says
`(unknown)` in a fainter, italic style and `vendorOf` returns `null`.

One spelling of that string, `VENDOR_UNKNOWN` in `web/assets/logic.js`, because
the Registrations table renders it as well.

## Common pitfalls

- **A chip is absent for a room row, not empty.** `sidebarItem` builds room
  rows too, so `vendorChip(null)` returns no node at all. A fallback that
  rendered unconditionally would put `(unknown)` beside every room name.
- **`registrations.ts`'s docblock forbids an OPERATOR field in
  `metadata_json`, and `vendor` is not one.** A wipe of an operator-typed field
  is unrecoverable data loss, which is why `agents.json` exists. A detected
  vendor is re-derived on every shim write, so a wipe self-heals — at the cost
  of the session-long window above, which is what the second write-site closes.

---

## Source files

| File                         | Role                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/shim/index.ts`          | writes the detected vendor into the agent row at boot                                             |
| `src/shim/tools/register.ts` | re-asserts it, so a `register` call cannot wipe it                                                |
| `src/adapters/index.ts`      | `vendorForFramework` — framework name to vendor                                                   |
| `src/cli/web/server.ts`      | `vendorOf` — declared beats detected, per peer                                                    |
| `web/assets/logic.js`        | `vendorDisplay` — the label and the `(unknown)` wording; `agentRow` carries it onto an Agents row |
| `web/assets/app.js`          | `vendorChip`, and the two sections that pass a vendor to `sidebarItem`                            |

## Related docs

- [State Directory](../03-infrastructure/state-directory.md) — `agents.json`, the declared half
- [Vendors](../05-supervision/vendors.md) — which CLIs the supervisor can drive
