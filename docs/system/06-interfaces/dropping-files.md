---
title: Dropping a file on the dashboard
updated: 2026-12-02
covers:
  - web/assets/app.js
  - web/assets/logic.js
  - web/assets/style.css
  - src/cli/web/server.ts
  - src/util/paths.ts
---

# Dropping a file on the dashboard

Dragging a file onto the dashboard puts a path in the composer, so the agent reading the message can open the file. There are two completely different ways that happens, and which one you get is decided by the browser, not by us.

---

## The two drag shapes

```
Finder or VS Code drag  ──▶  text/uri-list carries file:///…
                             the real local path goes in the composer
                             NOTHING is uploaded

a plain file drop       ──▶  no text/uri-list, no text/plain
                             only File.name and the bytes exist
                             the BYTES are uploaded, and the composer
                             shows where the server saved them
```

🛑 **A browser `File` exposes `.name` and no path at all.** That is a privacy boundary, not a gap to work around. Before #507 the composer inserted the bare filename and said so in a toast, which was honest and useless — the agent had a name it could not open.

## Where an upload lands

|                |                                                  |
| -------------- | ------------------------------------------------ |
| directory      | `stateDir()/uploads/<token>/<original filename>` |
| token          | 16 hex characters, from `newUploadToken()`       |
| directory mode | `0700`, like every other state-dir child         |
| file mode      | `0600`, through `writePrivateFileSync`           |

🛑 **The original filename is kept, and the token is what makes the path unique.** Two drops of `notes.txt` land in two directories rather than one becoming `notes (2).txt`. An agent handed the path reads the name the operator sees, and pruning old uploads is a directory listing rather than a name parse.

## The upload is read-only

**The agent reads a COPY.** An edit it makes to the uploaded file never reaches the file you dragged. Ruled by lee on 2026-12-02: _"let's start out with read-only for safty"_.

## The route

```
POST /api/uploads?name=<encoded filename>
     body:  the raw bytes, one file per request
     tier:  write
     200 →  { "path": "/Users/you/.chat-mcp/uploads/<token>/notes.txt",
              "name": "notes.txt" }
```

| status | when                                                                  |
| ------ | --------------------------------------------------------------------- |
| `400`  | no `name`, an empty body, or a name the sanitiser refuses — see below |
| `401`  | no api credential                                                     |
| `403`  | a `read`-only credential, or a cross-origin post                      |
| `413`  | over the cap, with `max_bytes` in the body                            |

## The filename sanitiser

**The name arrives from the browser, so it is attacker-controlled text.** It is REFUSED, never repaired — a silently rewritten name means the path the composer shows is not the path that was asked for.

| refused                  | why                                                           |
| ------------------------ | ------------------------------------------------------------- |
| `/`, `\` or a NUL        | a separator traverses; a NUL truncates a path in a C API      |
| `""`, `.`, `..`          | all three are `basename`-equal, so the rule above misses them |
| over **255 UTF-8 bytes** | `writeFileSync` throws `ENAMETOOLONG`, which would be a `500` |

🛑 **The length limit counts BYTES, not characters.** One emoji costs four of the 255, so a `name.length` check admits a name the filesystem then refuses.

🛑 **A resolved-path allowlist decides whether to write, not the blocklist above.** `resolve(...).startsWith(uploadsDir() + sep)` cannot be outrun by a spelling nobody enumerated, and `stateDir()` holds the api token, `agents.json` and the sockets — so an escape would be privilege escalation rather than an untidy filename. No name the blocklist admits reaches it today; the test asserts that property rather than driving the branch.

⚠️ **The name is read with `searchParams.get`, and that choice is load-bearing.** It decodes leniently, so `%zz` becomes the literal filename `%zz`. `decodeURIComponent` throws `URIError` on the same input, before any predicate can see a name, which would turn a malformed query into a `500`. A well-formed `%2e%2e%2f` still decodes to `../` and is refused as traversal.

⚠️ **A leading dot is allowed.** `.bashrc` as an upload name is ugly, not dangerous — it lands inside `uploads/<token>/` either way.

**No multipart parser.** One file per request, the name in the query, the bytes as the body. A dependency would buy nothing: the browser loops and posts each file itself.

🛑 **Nothing prunes `~/.chat-mcp/uploads`.** One directory per drop, kept forever. The per-request cap bounds how fast it grows and nothing bounds the total, and a single upload may be 160x a message body — 10 MB against the 64 KB `MAX_BODY_BYTES`. Retention is an open question, filed as #510.

**`write`, not `admin`.** The route saves bytes under the state dir and runs nothing, so it ranks with sending a message rather than with `/api/agents/start`. A `write` credential can already grow that same disk one message at a time, and the cap is what bounds how fast.

## The cap

|           |                                        |
| --------- | -------------------------------------- |
| env var   | `CHAT_MCP_UPLOAD_MAX_BYTES`            |
| default   | `10485760` (10 MB)                     |
| served at | `GET /api/whoami` → `upload_max_bytes` |

**It is checked twice, and the server is the authority.** The browser checks first only to avoid sending megabytes it will be refused for.

⚠️ **An absent cap refuses nothing.** The value is null until `/api/whoami` lands and after a failed fetch, so refusing on an unknown limit would break every drop during a slow boot.

## The visual cues

```
dragging over the window   .app-shell.is-dropping    a dashed outline and a tint
an upload in flight        .app-shell.is-uploading   a sweep bar across the top
```

🛑 **They are two different moments.** `is-dropping` ends the instant the pointer is released. An upload is not instant, so without the second cue the composer sits still with nothing on screen saying why.

## Common pitfalls

🛑 **The drop listener must not be `async`.** It reads the uri-list and the file list off `dataTransfer` synchronously, because a browser may neuter that object once the event turn ends. An upload that awaited first and read `.files` afterwards would find it empty.

🛑 **A refusal must drain the request body before answering.** The first cut of `handleUpload` answered `413` and closed the socket while the client was still writing, so the client's own write failed with `EPIPE` and it never read the status — measured, 4 of 6 runs. `tooLarge` now drains, bounded at one cap's worth.

🛑 **A `Content-Length` over the cap is refused without entering the read loop.** The streaming check behind it exists for a chunked body, which declares no length at all. Both branches have a test; without the chunked one the streaming check is dead code.

⚠️ **One decimal place cannot separate a near miss from the cap.** `10.04 MB` renders as `10 MB`, so a refusal would read "10 MB is over the 10 MB limit". `uploadRefusal` falls back to exact byte counts when the rendered pair collides.

⚠️ **The byte cap is compared with `>` on both sides.** A file exactly at the limit uploads. A `>=` in the browser would refuse a file the server accepts.

---

## Source files

| File                        | Role                                                                |
| --------------------------- | ------------------------------------------------------------------- |
| `web/assets/app.js`         | the drop listener, `handleDrop`, `uploadDroppedFiles`, `uploadOne`  |
| `web/assets/logic.js`       | `pathsFromUriList`, `dropInsertText`, `humanBytes`, `uploadRefusal` |
| `web/assets/style.css`      | `.is-dropping` and `.is-uploading`                                  |
| `src/cli/web/server.ts`     | `handleUpload`, `tooLarge`, `uploadMaxBytes`                        |
| `src/util/paths.ts`         | `uploadsDir`, `newUploadToken`, `uploadPathFor`, `ensureUploadDir`  |
| `src/cli/web/credential.ts` | `/api/uploads` in `WRITE_ROUTES`                                    |

## Related docs

- [state-directory.md](../03-infrastructure/state-directory.md) — what else lives under `stateDir()` and why it is `0700`
- [settings.md](../03-infrastructure/settings.md) — where operator configuration lives, and the env vars it reads
