// chat-mcp web UI — vanilla ES module, no build step.
//
// 🛑 THE DECISIONS LIVE IN ./logic.js, NOT HERE. This file owns the DOM and
// the events; anything that can be decided from values alone is imported, so
// it can be tested without a DOM. See chat-mcp#52.
import {
  acceptReopens,
  isPinnedToBottom,
  jumpLabel,
  moveIndex,
  nextUnreadBelow,
  shouldShowJump,
  streamPlan,
  suggestionsFor,
  enterShouldSend,
  styleSelection,
  styleEditAffordance,
  customStyleSubmission,
  menuEntriesFor,
  mentionSuggestionsFor,
  pushHistory,
  historyStep,
  historyKeyApplies,
  focusSearchKeyApplies,
  searchPlaceholder,
  searchAriaLabel,
  roomMetaLabel,
  messageMarkdown,
  cheatSheet,
  commandBlock,
  commandRows,
  atTokenAt,
  pathSuggestionsFor,
  pathsFromUriList,
  dropInsertText,
  uploadRefusal,
  clearConfirmText,
  clearResultText,
  gaugeDisplay,
  vendorDisplay,
  claimRow,
  claimsPanelEmpty,
  agentRow,
  childOnline,
  agentsPanelEmpty,
  registrationRows,
  registrationsPanelEmpty,
  registrationNotice,
  registrationFormError,
  loosenConfirmText,
  forgetConfirmText,
  planApproveLabel,
  planVerdictClass,
  planVerdictLabel,
  startVisible,
  stopAllConfirmText,
  stopAllVisible,
  stopButtonClass,
  stopButtonOrder,
  stopConfirmText,
  stopOutcomeText,
  gateControlDisplay,
  gateTargetFor,
  gateRisk,
  gateSubmission,
  matchPositionLabel,
  messageHash,
  messageIdFromHash,
  messageIdLabel,
  highlightSegments,
  jumpUrgency,
  messageMatchesSearch,
  nextMatchIndex,
  nextUnreadSince,
  searchableText,
  searchFilterEmpty,
  searchRequestUrl,
  remoteOnlyHits,
  remoteHitsLabel,
  activityEvent,
  nextPulses,
  dotTitle,
  PULSE_FAILSAFE_MS,
  SETTINGS_TABS,
  settingsTabSelection,
  SIDEBAR_SECTIONS,
  sidebarSignatures,
  sectionsToRebuild,
} from "./logic.js";
import {
  INVENTORY,
  INVENTORY_LABELS,
  INVENTORY_PREFIXES,
} from "./inventory.js";
//
// State model: single `state` object holds handle, current target, peers,
// rooms, and the messages for the current view. Every mutation goes through
// the render() function which reconciles by innerHTML-replacing the sidebar
// + message list. For MVP this is fine — small message counts, simple UI.
// If we outgrow it we migrate to React + react-window.

// #447 — how many out-of-window hits to ask for. The server caps at its own
// MAX_LIMIT and reports `truncated`, so this is a display budget, not a bound
// on the history searched.
const REMOTE_SEARCH_LIMIT = 50;

// 🛑 TYPING IS NOT A QUERY PER KEYSTROKE. "gate" would otherwise fire four
// searches over the full transcript and the first three are already stale.
const REMOTE_SEARCH_DEBOUNCE_MS = 250;
let remoteSearchTimer = null;

/**
 * Re-ask the server after the reader stops typing (#447).
 *
 * Clearing the box cancels in flight work and drops the hits immediately,
 * because waiting 250ms to remove a line the reader just dismissed reads as
 * lag.
 */
function scheduleRemoteSearch() {
  if (remoteSearchTimer !== null) clearTimeout(remoteSearchTimer);

  const term = state.searchTerm;

  if (term.trim() === "") {
    remoteSearchTimer = null;
    state.remote = { term: "", hits: [], truncated: false };
    return;
  }

  remoteSearchTimer = setTimeout(() => {
    remoteSearchTimer = null;
    void fetchRemoteHits(term);
  }, REMOTE_SEARCH_DEBOUNCE_MS);
}

const state = {
  handle: null,
  version: null,
  peers: [],
  claims: [], // #101 — live claims on shared resources
  // #40 — supervisors answering on their socket right now. NOT the `agents`
  // table, which records a pid nothing keeps fresh.
  agents: [],
  // The minute `renderSidebar` last ran in. The agents section signs it so a
  // clock-derived label keeps advancing (#399).
  nowMinute: 0,
  rooms: [],
  discoverRooms: [],
  currentTarget: null, // e.g. "#poker" or "@alice"
  messages: [],
  renderedCount: 0, // list length at last render, so a delta gives the unread count
  // What the DOM currently holds, so `streamPlan` can tell "two more arrived"
  // from "a different room" or "older messages loaded above".
  renderedTarget: null,
  renderedIds: [],
  // #102 — the filter term for the OPEN conversation. Not persisted: a filter
  // left on across a room switch hides messages for a reason the reader has
  // forgotten setting.
  searchTerm: "",
  // #447 — what `/api/search` found BEYOND the loaded window, for the open
  // conversation only. `term` is the term those hits answer, so a result that
  // lands after the box has moved on can be dropped instead of shown against
  // the wrong query.
  remote: { term: "", hits: [], truncated: false },
  unreadBelow: 0, // messages that arrived while the reader was scrolled up
  unreadSince: null, // when the OLDEST of them arrived (#121), ms, or null
  linkedId: null, // the message a link sent us to (#104), marked until it expires
  matchIndex: -1, // which filter match Enter has walked to, -1 for none
  suggest: null, // { items, index, kind, token } while the composer popover is open
  history: { entries: [], index: null, draft: null },
  // 🛑 NOT in `messages`. refresh() reassigns that wholesale on every wake,
  // so anything parked there vanishes the moment a peer says something.
  ephemeral: [],
  openMenuFor: null, // sidebar target whose (...) menu is open. NOT in the
  // DOM: it is an input of BOTH peers and rooms, and a peer event still
  // rebuilds peers (#399).
  approvals: [],
  // The project folder and home, from /api/whoami. A dropped file's path is
  // shown relative to these.
  roots: null,
  // The server's upload cap, so a doomed drop is refused before it is sent.
  uploadMaxBytes: null,
  theme: null, // set below
  //
  // 🛑 IT LIVES HERE AND NOT IN THE DOM. A peer event no longer reaches the
  // agents section (#399), but `nowMinute` is one of its inputs, so the first
  // render after a minute rolls rebuilds every row. An open editor held only
  // as a class is wiped mid-edit by that render.
  //
  // ⚠️ NOT A TIMER. Nothing polls, so a quiet bus never interrupts an edit.
  // #135 slice 4c — { gate, source } for the GLOBAL default, from /api/whoami.
  // Not derivable from the rows: a peer reports the global only while it has
  // no override of its own.
  gateDefault: null,
  // #397 slice 3b — which handle the threshold dialog is open on, or null.
  // It lives here and not in the DOM for the same reason the settings tab
  // does: a repaint has to put the dialog back on the handle it was showing.
  thresholdFor: null,
  // #240 — handles whose supervisor says they are producing output right now.
  // 🛑 IT LIVES HERE AND NOT IN THE DOM. renderSidebar() rebuilds every row on
  // any peer status change, so a pulse held only as a class is dropped by the
  // next `wake` — mid-turn, which is exactly when it is the only signal.
  activity: new Set(),
  // #132 slice 4a — the STORED (vendor, mode) pairs, from /api/agents. Not
  // `agents`, which is the socket register: a handle can be in either without
  // being in the other.
  registrations: { agents: {} },
  // What this build can spawn, served alongside the pairs. The route takes any
  // non-empty vendor string, so the form is the only thing that can refuse an
  // unspawnable one before it is stored.
  vendors: [],
  // This browser's OWN tier, from /api/whoami. The card says what it withholds
  // rather than rendering a control the route will 403.
  capabilities: [],
  // 🛑 IT LIVES HERE AND NOT IN THE DOM. A peer event no longer reaches the
  // registration section (#399), but storing a pair does, so a half-typed
  // handle held only in an input would not survive that rebuild.
  //
  // ⚠️ THIS KEY IS ALSO AN INPUT OF THE SECTION IT PROTECTS, so typing itself
  // triggers the rebuild. Recorded on #399.
  registrationDraft: { handle: "", vendor: "", mode: "docker" },
  // Bumped when something OTHER than typing has to rebuild the register form.
  // The draft is not signed, so this is the only way to ask.
  registrationError: null,
  // The tab the settings dialog is showing. In state and not only in the DOM
  // because a write handler inside a panel has to re-render the panel it is
  // on, and the DOM only says which tab LOOKS active.
  //
  // ⚠️ DERIVED FROM THE LIST, never the id written out. A reordered list would
  // otherwise open on a tab that is no longer first.
  settingsTab: SETTINGS_TABS[0].id,
  // #132 slice 4b — one handle's container plan, as `/api/agents/plan`
  // returned it. Keyed by handle so re-reading one row cannot blank another's.
  plans: {},
  // Which row's panel is open, at most one: the plan is seven lines and the
  // sidebar is narrow.
  planOpen: null,
  // The row with a request in flight, so every control on it can be disabled
  // without disabling another row's. Shared by the plan controls and Start:
  // a per-control flag would let one row run two requests at once.
  //
  // 🛑 EVERY CLEAR NAMES ITS OWN ROW. Three handlers hold this one field, so a
  // bare reset would let row A finishing re-enable row B mid-request.
  rowBusy: null,
  // Handles whose start was accepted but whose supervisor is not listening
  // yet. `/api/agents/start` answers 202 — handed off, not bound — so the live
  // list cannot name them and Start would otherwise still be offered.
  starting: new Set(),
};

const el = {
  app: document.getElementById("app"),
  loading: document.getElementById("loading"),
  myHandle: document.getElementById("my-handle"),
  sidebar: document.getElementById("sidebar"),
  paneTitle: document.getElementById("pane-title"),
  paneMeta: document.getElementById("pane-meta"),
  paneStyleWrap: document.getElementById("pane-style-wrap"),
  paneStyle: document.getElementById("pane-style"),
  paneStyleEdit: document.getElementById("pane-style-edit"),
  styleEditor: document.getElementById("style-editor"),
  styleEditorRoom: document.getElementById("style-editor-room"),
  styleEditorText: document.getElementById("style-editor-text"),
  styleEditorSave: document.getElementById("style-editor-save"),
  styleEditorCancel: document.getElementById("style-editor-cancel"),
  styleEditorError: document.getElementById("style-editor-error"),
  messages: document.getElementById("messages"),
  jumpNewest: document.getElementById("jump-newest"),
  suggest: document.getElementById("composer-suggest"),
  approvals: document.getElementById("approvals"),
  paneSearch: document.getElementById("pane-search"),
  composer: document.getElementById("composer"),
  composerInput: document.getElementById("composer-input"),
  composerSend: document.getElementById("composer-send"),
  themeToggle: document.getElementById("theme-toggle"),
  settingsOpen: document.getElementById("settings-open"),
  settings: document.getElementById("settings"),
  settingsClose: document.getElementById("settings-close"),
  settingsTabs: document.getElementById("settings-tabs"),
  threshold: document.getElementById("threshold"),
  thresholdBody: document.getElementById("threshold-body"),
  thresholdClose: document.getElementById("threshold-close"),
  settingsPanels: document.getElementById("settings-panels"),
};

// ── Theme ────────────────────────────────────────────────────────────────

function applyTheme(theme) {
  state.theme = theme;
  if (theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  try {
    localStorage.setItem("chat-mcp:theme", theme);
  } catch {
    /* private mode */
  }
}

function initTheme() {
  let stored = null;
  try {
    stored = localStorage.getItem("chat-mcp:theme");
  } catch {
    /* nothing */
  }
  if (stored === "dark" || stored === "light") {
    applyTheme(stored);
    return;
  }
  const prefersDark = window.matchMedia?.(
    "(prefers-color-scheme: dark)",
  ).matches;
  applyTheme(prefersDark ? "dark" : "light");
}

el.themeToggle.addEventListener("click", () => {
  applyTheme(state.theme === "dark" ? "light" : "dark");
});

// ── Settings modal (#397) ────────────────────────────────────────────────

/**
 * Which builder fills each tab's panel, keyed by tab id.
 *
 * 🛑 A TAB WITHOUT AN ENTRY IS SUPPORTED, NOT BROKEN. lee ruled a new tab must
 * be one entry in `SETTINGS_TABS` and nothing else, so a tab whose controls
 * have not moved yet falls back to the placeholder rather than throwing.
 *
 * Same shape as `SECTION_BUILDERS`, for the same reason: the lookup is data, so
 * adding a panel is a row here instead of a branch in the renderer.
 */
const SETTINGS_PANEL_BUILDERS = {
  agents: agentsPanel,
};

/**
 * The Agents tab: what is configured, then the default that applies to
 * everything not configured.
 *
 * 🛑 THE DEFAULT IS LAST, AND THAT IS THE SAME ORDER IT HELD IN THE SIDEBAR.
 * It is the weakest layer, so it reads after the specifics that override it.
 *
 * 🛑 RENDERED EVEN WITH NO AGENTS REGISTERED. The default applies to agents
 * spawned LATER, so hiding it on an empty panel hides it exactly when an
 * operator is about to start one.
 */
function agentsPanel() {
  return h("div", {}, [
    registrationSection(),
    ...(state.gateDefault === null
      ? []
      : [
          // 🛑 NO HEADING HERE. `gateControlDisplay` already renders
          // "Default gate 35%", so a heading above it repeats the same two
          // words. `.gate--global`'s own rule is the separator.
          h("div", { className: "settings__group" }, [
            gateControl({
              scope: "global",
              handle: null,
              resolved: state.gateDefault,
            }),
          ]),
        ]),
  ]);
}

/**
 * 🛑 THIS RENDERS FROM `SETTINGS_TABS` AND IS NEVER CALLED BY renderSidebar().
 * Being outside the sidebar's render path is the whole reason the modal exists:
 * a control in there is destroyed by the next peer event, mid-use.
 */
function renderSettings(requested) {
  const active = settingsTabSelection(requested);

  // 🛑 THE RESOLVED ID, NOT `requested`. An unknown id stored here would be
  // handed straight back by the next caller.
  state.settingsTab = active;

  el.settingsTabs.replaceChildren(
    ...SETTINGS_TABS.map((tab) =>
      h(
        "button",
        {
          type: "button",
          className: `settings__tab${tab.id === active ? " is-active" : ""}`,
          role: "tab",
          "aria-selected": tab.id === active ? "true" : "false",
          "data-settings-tab": tab.id,
          onclick: () => renderSettings(tab.id),
        },
        [tab.label],
      ),
    ),
  );

  const built = SETTINGS_PANEL_BUILDERS[active]?.();

  // A tab whose controls have not moved in yet names what is coming, so it is
  // not an empty box that reads as broken.
  el.settingsPanels.replaceChildren(
    built ??
      h("p", { className: "settings__placeholder" }, [
        `${SETTINGS_TABS.find((t) => t.id === active).label} settings move here.`,
      ]),
  );
}

/**
 * Repaint the open panel without moving the operator off their tab.
 *
 * 🛑 `state.settingsTab`, NEVER `null`. `settingsTabSelection(null)` resolves to
 * the first tab, so a null argument here would pull an operator on the Rooms tab
 * back to Agents in the middle of what they were doing.
 *
 * Eight handlers call this. They used to call `renderSidebar()`, which is where
 * their controls used to live.
 */
function repaintSettings() {
  renderSettings(state.settingsTab);
}

el.settingsOpen.addEventListener("click", () => {
  renderSettings(null);
  el.settings.showModal();
});

el.settingsClose.addEventListener("click", () => {
  el.settings.close();
});

// ── Threshold modal (#397 slice 3b) ──────────────────────────────────────

/**
 * One handle's restart threshold, opened from that row's `\u22ef` menu.
 *
 * 🛑 THE HANDLE IS THE ONLY INPUT. `menuEntriesFor` is pure and is given the
 * row's label, so the gate and the current fill are resolved HERE, out of
 * state, by `gateTargetFor`.
 *
 * 🛑 THE FILL IS CARRIED, AND THAT IS THE WHOLE REASON THIS IS A MODAL AND NOT
 * A PROMPT. The control used to sit beside the gauge; without the fill the
 * operator loses the number they were reacting to and `gateRisk` has nothing
 * to compare a typed threshold against.
 *
 * ⚠️ A NULL FILL IS A REAL STATE, NOT A MISSING ONE. A vendor with no context
 * window, a handle that has never reported, and a row gone stale all resolve
 * null — `gateRisk` already takes null and says nothing rather than guessing.
 */
function renderThreshold(handle) {
  const target = gateTargetFor(handle, state);

  el.thresholdBody.replaceChildren(
    target === null
      ? // 🛑 SAYS SO RATHER THAN RENDERING AN EMPTY BOX. A row can leave
        // between the menu opening and this call, and a blank dialog and a
        // broken one look identical.
        h("p", { className: "settings__placeholder" }, [
          `${handle} is no longer on screen, so its threshold cannot be read.`,
        ])
      : gateControl({
          scope: "handle",
          handle,
          resolved: { gate: target.gate, source: target.source },
          fillPercent: target.fillPercent,
        }),
  );
}

/** Open the threshold dialog on one handle. Render first, then show. */
function openThreshold(handle) {
  state.thresholdFor = handle;
  renderThreshold(handle);
  el.threshold.showModal();
}

/**
 * Repaint the threshold dialog if it is open, keeping it on its handle.
 *
 * 🛑 GUARDED ON `open`. `renderThreshold` reads state the sidebar also drives,
 * so calling it on a closed dialog is work nobody sees.
 */
function repaintThreshold() {
  if (el.threshold.open && state.thresholdFor !== null) {
    renderThreshold(state.thresholdFor);
  }
}

el.thresholdClose.addEventListener("click", () => {
  el.threshold.close();
  state.thresholdFor = null;
});

// ── API ──────────────────────────────────────────────────────────────────

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers ?? {}) },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API ${path} ${res.status}: ${body}`);
  }
  return res.json();
}

async function fetchWhoami() {
  const data = await api("/api/whoami");
  state.handle = data.handle;
  state.version = data.version;
  state.peers = data.peers;
  state.rooms = data.rooms;
  state.discoverRooms = data.discoverRooms;
  state.roots = data.roots ?? null;
  state.uploadMaxBytes = data.upload_max_bytes ?? null;
  state.gateDefault = data.context_gate_default ?? null;
  state.capabilities = data.capabilities ?? [];
  el.myHandle.textContent = `${data.handle} · v${data.version}`;
}

async function fetchMessages(target) {
  if (!target) {
    state.messages = [];
    return;
  }
  const messages = await api(
    `/api/messages?target=${encodeURIComponent(target)}&limit=200`,
  );
  state.messages = messages;

  // Marking read is a separate POST on purpose: a mutation on the GET above
  // would fire from an <img> tag on any page the operator visits.
  if (target.startsWith("#") && messages.length > 0) {
    const newest = messages.reduce((max, m) => Math.max(max, m.id), 0);
    try {
      await api("/api/rooms/read", {
        method: "POST",
        body: JSON.stringify({ room: target, up_to_id: newest }),
      });
    } catch {
      /* the badge is stale until the next open; not worth a toast */
    }
  }
}

async function sendMessage(target, body, kind = "chat") {
  return api("/api/messages", {
    method: "POST",
    body: JSON.stringify({ target, body, kind }),
  });
}

async function joinRoom(room) {
  return api("/api/rooms/join", {
    method: "POST",
    body: JSON.stringify({ room }),
  });
}

// ── Render ───────────────────────────────────────────────────────────────

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "className") node.className = v;
    else if (k === "html") node.innerHTML = v;
    else if (k.startsWith("on"))
      node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined && v !== false)
      node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (typeof c === "string") node.appendChild(document.createTextNode(c));
    else node.appendChild(c);
  }
  return node;
}

/**
 * #399 — the sidebar used to open with `el.sidebar.innerHTML = ""`, so a peer
 * status change destroyed the registration form, an open (...) menu and a gate
 * editor mid-edit. Five features had each routed around it separately.
 *
 * Only the sections whose own inputs changed are rebuilt. `data-section` makes
 * the DOM the record of what is mounted, so a sidebar that was emptied by
 * anything else recovers on the next call.
 *
 * ⚠️ UNPROVEN HERE: that the nodes replaced are the ones the planner named.
 * No test runs this file in a browser — that is #330.
 */
const SECTION_BUILDERS = {
  claims: claimsSection,
  agents: agentsSection,
  peers: peersSection,
  rooms: roomsSection,
  discover: discoverSection,
};

let sidebarSigs = {};

function renderSidebar() {
  // 🛑 STAMPED HERE, NOT WHERE THE PAYLOAD IS FETCHED. `fetchLiveAgents` is
  // not on a timer, so a bucket written beside it would never move on a wake
  // that fetched nothing. The agents section declares this as an input.
  state.nowMinute = Math.floor(Date.now() / 60_000);

  const next = sidebarSignatures(state);

  // An empty sidebar has no nodes to keep, so every section is due.
  const due =
    el.sidebar.children.length === 0
      ? SIDEBAR_SECTIONS.map((s) => s.key)
      : sectionsToRebuild(sidebarSigs, next);

  // 🛑 READ BEFORE THE FIRST MUTATION. Replacing a node resets the scroll of
  // the container, which is the same restore the message pane does.
  const prevScrollTop = el.sidebar.scrollTop;

  for (const { key } of SIDEBAR_SECTIONS) {
    const mounted = el.sidebar.querySelector(
      `:scope > [data-section="${key}"]`,
    );

    if (!due.includes(key)) continue;

    const built = SECTION_BUILDERS[key]();
    if (built !== null) built.dataset.section = key;

    if (mounted !== null && built !== null)
      el.sidebar.replaceChild(built, mounted);
    else if (mounted !== null) el.sidebar.removeChild(mounted);
    else if (built !== null)
      el.sidebar.insertBefore(built, nextMountedAfter(key));
  }

  sidebarSigs = next;

  // 🛑 AFTER THE REBUILD LOOP, AND IT RUNS WHETHER OR NOT AGENTS REBUILT.
  // That is the whole point: `peers` is not an agents input, so a child going
  // offline moves no signature here. A rebuild paints the fresh value anyway
  // and this is a no-op; a SKIP is the case it exists for.
  paintAgentDots();

  el.sidebar.scrollTop = prevScrollTop;
}

/**
 * Repaint each agent row's online dot from the current peer list (#374).
 *
 * 🛑 IN PLACE, NEVER THROUGH A REBUILD. `state.peers` changes on every
 * `whoami`, and rebuilding the agents section would discard a half-typed gate
 * percent — `gateControl`'s input holds its value in the DOM. #240 reached the
 * same conclusion about the 250ms activity pulse, and this is its shape.
 *
 * ⚠️ SCOPED TO `.agent >`, so it cannot touch the peers section's own rows.
 * Those carry the same `data-handle` and are rebuilt from state correctly.
 */
function paintAgentDots() {
  for (const agent of state.agents ?? []) {
    const child = agent?.child?.handle;
    if (typeof child !== "string") continue;

    const row = el.sidebar.querySelector(
      `.agent > .sidebar__item[data-handle="${CSS.escape(child)}"]`,
    );
    if (row === null) continue;

    row.classList.toggle("is-online", childOnline(state.peers, child));
  }
}

/**
 * The mounted node of the first section that sorts AFTER `key`, or null for
 * append. A section can be absent — `discover` renders nothing with nothing to
 * discover — so the anchor is the next one that is actually mounted.
 */
function nextMountedAfter(key) {
  const order = SIDEBAR_SECTIONS.map((s) => s.key);
  for (const later of order.slice(order.indexOf(key) + 1)) {
    const node = el.sidebar.querySelector(`:scope > [data-section="${later}"]`);
    if (node !== null) return node;
  }

  return null;
}

function claimsSection() {
  // Claims (#101) — ABOVE Peers on purpose. Who holds the gate is the thing
  // an agent has to know before starting anything, and it used to live only
  // in chat scrollback.
  const claims = state.claims.map((c) => claimRow(c, { me: state.handle }));
  return h("div", { className: "sidebar__section" }, [
    h("div", { className: "sidebar__heading" }, ["Claims"]),
    ...(claims.length === 0
      ? // 🛑 SAYS it is empty. A blank panel and a panel that failed to load
        // look identical, which is #103's frozen gauge in a different place.
        [h("div", { className: "sidebar__empty" }, [claimsPanelEmpty()])]
      : claims.map((c) =>
          h(
            "div",
            {
              className: `claim${c.stale ? " claim--stale" : ""}${c.mine ? " claim--mine" : ""}`,
              title: `${c.holder} · ${c.age} · ${c.expiry}${c.note ? ` · ${c.note}` : ""}`,
            },
            [
              h("div", { className: "claim__resource" }, [c.resource]),
              h("div", { className: "claim__meta" }, [
                `${c.holder} · ${c.age}`,
              ]),
            ],
          ),
        )),
  ]);
}

function agentsSection() {
  // Running agents (#40) — BELOW Claims and ABOVE Peers. A claim says what is
  // locked; this says what is RUNNING, and stopping one is the most
  // consequential thing this page can do.
  const agents = state.agents.map((a) => agentRow(a));
  return h("div", { className: "sidebar__section" }, [
    h("div", { className: "sidebar__heading" }, ["Agents"]),
    ...(agents.length === 0
      ? // 🛑 SAYS it is empty, for the same reason as the claims panel: a
        // blank panel and a failed fetch look identical.
        [h("div", { className: "sidebar__empty" }, [agentsPanelEmpty()])]
      : agents.map((a) =>
          // 🛑 THE SUPERVISOR HANDLE IS ON THE TOOLTIP, NOT IN A DEAD
          // ATTRIBUTE. The row reads as the child, because that is the handle a
          // human messages. The supervisor is still the only thing
          // `/api/agents/stop` accepts and the only thing a terminal can kill,
          // so an operator has to be able to find it — and a `data-` attribute
          // nothing reads cannot tell them. #374 asked for a tooltip or an
          // attribute; the tooltip is the one with a reader.
          h("div", { className: "agent", title: `supervisor: ${a.handle}` }, [
            // 🛑 THE SAME ROW COMPONENT AS A PEER, on lee's ruling of
            // 2026-11-21: *"i'd like the dockerized agents to look like other
            // agents like yourselves look in the web ui"*. The clickable row
            // that opens a DM is the most visible half of that.
            //
            // ⚠️ NOT CLICKABLE WITH NO CHILD. A supervisor binds its socket
            // before its child's first bus touch, and in that window there is
            // no handle to message — a row targeting the supervisor would open
            // a conversation that can never receive anything.
            a.childHandle === null
              ? h("div", { className: "agent__head" }, [
                  h("span", { className: "agent__handle" }, [a.label]),
                  gaugeChip(a.gauge),
                ])
              : sidebarItem({
                  label: a.label,
                  target: a.childHandle,
                  // 🛑 NEVER A LITERAL `true`. A live supervisor does not mean a
                  // connected child — a Cursor handle is offline between turns.
                  online: childOnline(state.peers, a.childHandle),
                  active: state.currentTarget === a.childHandle,
                  kind: "peer",
                  gauge: a.gauge,
                  // 🛑 THE SAME CHIP AS A PEER ROW, on lee's ruling quoted
                  // above. This agent also owns a Peers row, and labelling one
                  // of the two is the divergence that ruling forbids.
                  vendor: vendorDisplay(a.vendor),
                }),
            // #415 slice 2 — THE DEFAULT BUTTON COMES FIRST, and which one that
            // is arrives already resolved as `defaultStopMode`. The labels and
            // the order live in `stopButtonOrder`, so neither is decided here.
            h(
              "div",
              { className: "agent__actions" },
              stopButtonOrder(a.defaultStopMode).map((b) =>
                stopButton(b.label, a.handle, b.mode),
              ),
            ),
            // #135 slice 4c — BELOW the stops. A gate change takes effect on
            // the NEXT restart, so it is the quieter control of the two and
            // must not sit above the one that acts now.
            //
            // 🛑 SKIPPED FOR A SUPERVISOR WITH NO CHILD. There is no agent to
            // gate, and `gateFields` was never resolved for a null child.
            // #397 slice 3b — the per-row gate control moved onto this row's
            // `⋯` menu as `Set Threshold`, which opens a modal.
            //
            // 🛑 THE GATE IS STILL ON THE ROW, AS COLOUR. It scales the
            // gauge's bands, so two agents on different thresholds turn amber
            // at different fills. What left is the LEGEND, not the gate.
          ]),
        )),
    // The sweep sits BELOW the rows (#40). The operator reads what is running
    // before they reach the control that stops all of it.
    //
    // 🛑 HIDDEN FOR ONE AGENT, because that row's own Stop already stops it.
    // `stopAllVisible` is an affordance and NOT a precondition — the route
    // enumerates live sockets itself, so a count that falls to 1 between this
    // render and the click still sweeps correctly.
    ...(stopAllVisible(agents.length)
      ? [
          h("div", { className: "agents__sweep" }, [
            stopButton("Stop all", null, "graceful"),
            stopButton("Stop all now", null, "now"),
          ]),
        ]
      : []),
  ]);
}

function peersSection() {
  // Peers
  //
  // 🛑 EVERY PEER, INCLUDING SUPERVISED CHILDREN (#482). lee ruled a supervised
  // agent gets a row here as well as in the agents section, so there is no
  // filter left to apply and `state.peers` is the whole list.
  const peers = state.peers;

  return h("div", { className: "sidebar__section" }, [
    h("div", { className: "sidebar__heading" }, ["Peers"]),
    ...(peers.length === 0
      ? [h("div", { className: "sidebar__empty" }, ["(none online)"])]
      : peers.map((p) =>
          sidebarItem({
            label: p.handle,
            target: p.handle,
            online: p.online,
            active: state.currentTarget === p.handle,
            kind: "peer",
            gauge: gaugeDisplay(p),
            vendor: vendorDisplay(p.vendor),
          }),
        )),
  ]);
}

function roomsSection() {
  // Joined rooms
  return h("div", { className: "sidebar__section" }, [
    h("div", { className: "sidebar__heading" }, ["Rooms"]),
    ...(state.rooms.length === 0
      ? [h("div", { className: "sidebar__empty" }, ["(none joined)"])]
      : state.rooms.map((r) =>
          sidebarItem({
            label: r.name,
            target: r.name,
            online: true,
            active: state.currentTarget === r.name,
            kind: "room",
            unread: r.unread ?? 0,
          }),
        )),
  ]);
}

// 🛑 RETURNS null WHEN THERE IS NOTHING TO DISCOVER, and the planner treats
// null as "no node". The old code omitted the appendChild instead.
function discoverSection() {
  if (state.discoverRooms.length === 0) return null;

  return h("div", { className: "sidebar__section" }, [
    h("div", { className: "sidebar__heading" }, ["Discover"]),
    ...state.discoverRooms.map((r) =>
      h(
        "div",
        {
          className: "sidebar__item sidebar__discover",
          onclick: async () => {
            await joinRoom(r.name);
            await fetchWhoami();
            selectTarget(r.name);
          },
        },
        [
          h("span", { className: "sidebar__item-dot" }),
          h("span", { className: "sidebar__item-label" }, [`+ ${r.name}`]),
        ],
      ),
    ),
  ]);
}

/**
 * The context-usage chip. ONE copy, because the peer row and the agent row
 * both show it and a second would be free to drift from `gaugeDisplay`.
 */
/**
 * The vendor chip beside a peer's handle (#482 slice 2b).
 *
 * 🛑 null MEANS NO CHIP, NOT AN UNKNOWN VENDOR. `sidebarItem` builds room rows
 * too, and a fallback that rendered unconditionally would put "(unknown)"
 * beside every room name. `vendorDisplay` owns the unknown WORDING; this
 * function owns whether a chip exists at all.
 */
function vendorChip(vendor) {
  return vendor === null
    ? null
    : h(
        "span",
        {
          className: `sidebar__item-vendor${vendor.known ? "" : " is-unknown"}`,
          title: vendor.title,
        },
        [vendor.text],
      );
}

function gaugeChip(gauge) {
  // #103 — a stale reading shows a dash, never its last number. The digits
  // are what people act on, so a greyed-out 100% would repeat the 28-day
  // incident rather than end it.
  // 🛑 `n/a` AND NOT A SECOND DASH (#371). Stale already renders `\u2013`, so
  // reusing it would put the two states this change exists to separate back
  // under one glyph.
  const text =
    gauge?.band === "unreported"
      ? "n/a"
      : gauge?.percent === null
        ? "\u2013"
        : `${gauge?.percent}%`;

  return gauge?.show
    ? h(
        "span",
        {
          className: `sidebar__item-gauge is-${gauge.band}`,
          title: gauge.title,
        },
        [text],
      )
    : null;
}

/**
 * One stop control (#40). `target` is a supervisor handle, or null for the
 * sweep.
 *
 * The danger colour is `stopButtonClass`'s call, not this function's.
 */
function stopButton(label, target, mode) {
  return h(
    "button",
    {
      className: stopButtonClass(mode),
      type: "button",
      onclick: () => stopAgents(target, mode),
    },
    [label],
  );
}

/**
 * One gate control — the current gate, and a form to change it (#135 slice 4c).
 *
 * 🛑 THE ROW'S GATE BELONGS TO THE CHILD, NOT THE SUPERVISOR. `stopAgents`
 * posts the SUPERVISOR handle because that is what owns the socket; a gate is
 * stored against the agent the supervisor restarts, so this posts
 * `child.handle`. Sending the supervisor handle here would 404, and the two
 * handles differ by a suffix, so the mistake reads as correct.
 *
 * 🛑 THE FOOTER IS ALWAYS OPEN AND THE ROWS ARE NOT. A row's gate is usually
 * inherited and rarely changed, so an edit form on every row is noise. The
 * footer IS the control for the default — collapsing it would hide the only
 * place the default can be set.
 */
function gateControl({ scope, handle, resolved, fillPercent = null }) {
  const d = gateControlDisplay(resolved, { scope, fillPercent });
  const global = scope === "global";
  // 🛑 BOTH CALL SITES RENDER OPEN, AND NEITHER COLLAPSES. The global control
  // is the only place the default can be set; the handle control is now inside
  // a dialog whose own open state IS the editor's. `state.gateEditing` existed
  // to collapse a row editor that no longer exists.

  // Built before the input so the `oninput` handler can close over it. The
  // note reflects the TYPED value, not the stored one, which is the whole
  // reason gateRisk is a pure function of both.
  const note = h("div", { className: "gate__note" }, []);
  const paint = (risk) => {
    note.textContent = risk ? risk.message : "";
    note.className = `gate__note${risk ? ` gate__note--${risk.severity}` : ""}`;
  };

  if (!global) paint(d.risk);

  const input = h("input", {
    className: "gate__input",
    type: "text",
    inputmode: "numeric",
    value: global ? "" : String(d.gate),
    placeholder: global ? String(d.gate) : "",
    "aria-label": global
      ? "Default gate percent"
      : `Gate percent for ${handle}`,
    oninput: (e) => {
      if (global) return;
      const parsed = gateSubmission(e.target.value, { scope });
      paint(parsed.ok ? gateRisk(parsed.gate, fillPercent) : null);
    },
    onkeydown: (e) => {
      if (e.key === "Enter") submit();
    },
  });

  const submit = () => setGate(scope, handle, input.value);

  return h("div", { className: `gate${global ? " gate--global" : ""}` }, [
    h("div", { className: "gate__head" }, [
      h("span", { className: "gate__label", title: d.label }, [d.label]),
    ]),
    h("div", { className: "gate__form" }, [
      input,
      h("span", { className: "gate__pct" }, ["%"]),
      h("button", { className: "gate__btn", type: "button", onclick: submit }, [
        "Set",
      ]),
      // 🛑 OFFERED ONLY WHERE AN OVERRIDE EXISTS TO REMOVE. On an
      // inherited gate a clear reports success and changes nothing, and
      // the global has no layer below it at all.
      d.canClear
        ? h(
            "button",
            {
              className: "gate__btn",
              type: "button",
              onclick: () => setGate(scope, handle, ""),
            },
            ["Clear"],
          )
        : null,
    ]),
    note,
  ]);
}

/**
 * Validate what was typed, then post it (#135 slice 4c).
 *
 * 🛑 REFUSED IN THE BROWSER BEFORE A ROUND TRIP. `gateSubmission` carries the
 * same four clauses as the storage predicate, plus the scope rule: an empty
 * box is a CLEAR for a handle and illegal for the global, which has no layer
 * below it to fall back to.
 */
async function setGate(scope, handle, raw) {
  const global = scope === "global";
  const parsed = gateSubmission(raw, { scope });

  if (!parsed.ok) return toast(parsed.reason, "error");

  try {
    await api("/api/context-gate", {
      method: "POST",
      body: JSON.stringify(
        scope === "global"
          ? { gate: parsed.gate }
          : { handle, gate: parsed.gate },
      ),
    });
    toast(
      parsed.gate === null
        ? `${handle} is back on the default gate`
        : `gate for ${scope === "global" ? "new agents" : handle} is now ${parsed.gate}%`,
    );
  } catch (e) {
    toast(`gate change failed: ${e.message}`, "error");
  }

  // Refetched either way: a refused POST and a thrown request both leave the
  // panel showing a number nobody has re-read.
  // 🛑 BOTH SURFACES, FOR EITHER SCOPE. A handle with no override of its own
  // resolves through the global, so one global submit moves every inheriting
  // row's number, its `· global` source AND the fill at which its gauge
  // changes colour. A handle override moves that handle out of the default's
  // reach, which the row shows and the dialog does not.
  await Promise.all([fetchWhoami(), fetchLiveAgents()]);
  renderSidebar();
  repaintSettings();
  repaintThreshold();
}

function sidebarItem({
  label,
  target,
  online,
  active,
  kind,
  unread = 0,
  gauge = null,
  vendor = null,
}) {
  const open = state.openMenuFor === target;
  // 🛑 THE KIND GATE BELONGS ON BOTH PATHS, NOT JUST THE LOOKUP. `target` is a
  // room NAME for a room row, so without this a pulse naming `#mcp` animates
  // that room's dot on the next rebuild — `paintPulse`'s scoped selector
  // refuses it, and then `renderSidebar` does it anyway.
  const working = kind === "peer" && state.activity.has(target);
  // 🛑 role="img" IS WHAT MAKES THE LABEL REACH A SCREEN READER. aria-label on
  // a bare span is ignored, because a span has no role to name.
  const dotState = dotTitle({ kind, working });
  return h(
    "div",
    {
      className: `sidebar__item${online ? " is-online" : ""}${active ? " is-active" : ""}${working ? " is-working" : ""}`,
      // #240 — the pulse handler finds ONE row by these and mutates it in place.
      // A tick arrives every 250ms, so it must never go through renderSidebar().
      // 🛑 `data-kind` IS WHAT MAKES THE BYPASS SAFE, NOT DECORATION. Rooms carry
      // `data-handle` too, because `target` is a room NAME for a room row. Without
      // this attribute in the selector, a pulse naming `#mcp` would find the room
      // row and dress it as a working peer until the next rebuild undressed it.
      "data-kind": kind,
      "data-handle": target,
      onclick: () => selectTarget(target),
    },
    [
      h("span", {
        className: "sidebar__item-dot",
        title: dotState,
        "aria-label": dotState,
        role: dotState === null ? null : "img",
      }),
      h("span", { className: "sidebar__item-label" }, [label]),
      vendorChip(vendor),
      unread > 0
        ? h("span", { className: "sidebar__item-unread" }, [`(${unread})`])
        : null,
      gaugeChip(gauge),
      h(
        "button",
        {
          className: "sidebar__item-actions",
          type: "button",
          "aria-label": `Actions for ${label}`,
          "aria-expanded": open ? "true" : "false",
          // Without this the row's own click runs too and switches conversation.
          onclick: (e) => {
            e.stopPropagation();
            toggleItemMenu(target);
          },
        },
        ["\u22ef"],
      ),
      open ? itemMenu({ target, kind, label }) : null,
    ],
  );
}

/**
 * 🛑 `target` AND `label` ARE NOT THE SAME HANDLE, AND ONLY ONE IS GATEABLE.
 * `agentRow` documents `label` as falling back to the SUPERVISOR handle when a
 * child has not bound yet; `target` is the child by construction. They are
 * equal for every row built today, so a `label` here would be correct by
 * coincidence — and the two differ by a suffix, which is how the Stop button's
 * own docblock describes reading as correct and coming back 404.
 */
function itemMenu({ kind, label, target }) {
  const handlers = {
    prefill: (e) => prefillComposer(e.prefill),
    copyName: () => copyTargetName(label),
    leaveRoom: () => leaveRoomEntry(label),
    deleteRoom: () => deleteRoomEntry(label),
    // 🛑 `target`, LIKE ITS TWO NEIGHBOURS. `label` is the same string at every
    // call site today, so this was correct by equality and nothing asserted the
    // equality. The day `label` becomes a display name, Kick removes the wrong
    // handle while the other two keep working.
    kickPeer: () => kickPeer(target),
    setThreshold: () => openThreshold(target),
    toggleMentionsOnly: () => toggleMentionsOnly(target),
  };

  return h(
    "div",
    {
      className: "item-menu",
      role: "menu",
      onclick: (e) => e.stopPropagation(),
    },
    menuEntriesFor(kind, label).map((e) =>
      // 🛑 THE CHECKMARK IS READ HERE, NOT IN `menuEntriesFor`. That function
      // is pure and `label` is all it gets; the current rule needs the peer
      // row, which only this side can see.
      menuEntry(e, handlers[e.action], e.checkable && mentionsOnlyOf(target)),
    ),
  );
}

function menuEntry(entry, action, checked = false) {
  // 🛑 A MISSING HANDLER IS A DEAD BUTTON, NOT AN ERROR. onclick closes the
  // menu before it would throw, so an action added in logic.js and never
  // wired here reads as "the app is fine". Disabled says otherwise. Not a
  // throw: one bad key must not blank the sidebar. Found by claude1.
  if (!action) {
    console.error(`sidebar menu: no handler for action "${entry.action}"`);

    return h(
      "button",
      {
        className: "item-menu__entry",
        type: "button",
        role: "menuitem",
        disabled: true,
        title: `${entry.text} is not wired up`,
      },
      [entry.text],
    );
  }

  return h(
    "button",
    {
      // 🛑 is-destructive is per-entry now. Every entry carried it while Kick
      // and Delete were the only two, so a new neighbour would have rendered
      // in the danger colour and read as destructive.
      className: `item-menu__entry${entry.destructive ? " is-destructive" : ""}`,
      type: "button",
      role: "menuitem",
      title: entry.title,
      onclick: () => {
        closeItemMenu();
        action(entry);
      },
      // 🛑 `menuitemcheckbox`, NOT `menuitem`. A screen reader announces the
      // checked state off the role, so a bare ✓ in the text would be the only
      // thing carrying it and would reach nobody not looking at the pixels.
      ...(entry.checkable
        ? { role: "menuitemcheckbox", "aria-checked": String(checked) }
        : {}),
    },
    [checked ? `${entry.text} \u2713` : entry.text],
  );
}

/**
 * Opens a command in the composer rather than running it.
 *
 * 🛑 NOTHING IS SENT. The menu cannot know the message text, and a window
 * .prompt would lose name completion, sent-line history and Shift-Enter.
 * Ruled by lee.
 *
 * Replaces whatever is there: the menu is a fresh start, and appending to a
 * half-typed line produces a command in the middle of a sentence.
 */
function prefillComposer(text) {
  el.composerInput.value = text;
  el.composerInput.focus();
  el.composerInput.setSelectionRange(text.length, text.length);
  // The composer's own input handler drives the completion list, and setting
  // .value does not fire it.
  el.composerInput.dispatchEvent(new Event("input", { bubbles: true }));
}

async function copyTargetName(label) {
  await copyToClipboard(label, `copied ${label}`);
}

/**
 * Leaves a room from its own row, which the `/leave` command cannot do —
 * that one acts on the CURRENT target, so leaving another room meant
 * switching to it first.
 */
async function leaveRoomEntry(room) {
  try {
    await api("/api/rooms/leave", {
      method: "POST",
      body: JSON.stringify({ room }),
    });
    // Only the room you were IN leaves you with nothing to look at.
    if (state.currentTarget === room) state.currentTarget = null;
    toast(`left ${room}`, "info");
    await fetchWhoami();
    renderSidebar();
    renderPaneHeader();
    renderMessages();
  } catch (e) {
    toast(`leave failed: ${e.message}`, "error");
  }
}

async function deleteRoomEntry(room) {
  const ok = window.confirm(
    `Delete ${room}?\n\n` +
      "The room, every membership and every message ever sent to it are " +
      "deleted for EVERYONE, not just you. This cannot be undone.",
  );
  if (!ok) return;
  try {
    await api("/api/rooms/delete", {
      method: "POST",
      body: JSON.stringify({ room }),
    });
    toast(`deleted ${room}`, "info");
    if (state.currentTarget === room) state.currentTarget = null;
    await fetchWhoami();
    renderSidebar();
    renderPaneHeader();
    renderMessages({ forceBottom: true });
  } catch (e) {
    toast(`delete failed: ${e.message}`, "error");
  }
}

async function clearConversation(target) {
  const ok = window.confirm(clearConfirmText(target));
  if (!ok) return;
  try {
    const { cleared } = await api("/api/messages/clear", {
      method: "POST",
      body: JSON.stringify({ target }),
    });
    // A count of 0 is a success — see `clearResultText`.
    toast(clearResultText(cleared, target), "info");
    await refresh();
  } catch (e) {
    toast(`clear failed: ${e.message}`, "error");
  }
}

function toggleItemMenu(target) {
  state.openMenuFor = state.openMenuFor === target ? null : target;
  renderSidebar();
}

function closeItemMenu() {
  if (state.openMenuFor === null) return;
  state.openMenuFor = null;
  renderSidebar();
}

/**
 * The rule `handle` is woken by right now, straight off its peer row.
 *
 * ⚠️ FALSE FOR A HANDLE WITH NO ROW. A room row reaches here with a room name
 * when some future entry is marked checkable, and an unknown handle is not
 * mentions-only — it is unknown. The menu must render either way.
 */
function mentionsOnlyOf(handle) {
  return (
    state.peers.find((p) => p.handle === handle)?.mentions_only_effective ===
    true
  );
}

/**
 * Flip whether a room post has to name this agent to wake it.
 *
 * 🛑 IT WRITES AN EXPLICIT 1 OR 0, NEVER `null`. Clearing the override would
 * hand the handle back to the computed default, and for a supervised agent
 * that default is ON — so "turn it off" would silently turn it back on. The
 * menu has one click and therefore cannot offer the third state.
 *
 * 🛑 THE FLIP IS OFF THE EFFECTIVE VALUE, NOT THE STORED ONE. A supervised
 * agent with `mentions_only: null` is already ON, so flipping the stored
 * `null` would read as OFF and the click would do nothing visible.
 */
async function toggleMentionsOnly(handle) {
  const next = mentionsOnlyOf(handle) ? 0 : 1;
  try {
    await api("/api/mentions-only", {
      method: "POST",
      body: JSON.stringify({ handle, mentions_only: next }),
    });
    toast(
      next === 1
        ? `${handle} wakes on mentions only`
        : `${handle} wakes on every post`,
      "info",
    );
    await fetchWhoami();
    renderSidebar();
  } catch (e) {
    toast(`could not change ${handle}'s wake rule: ${e.message}`, "error");
  }
}

async function kickPeer(handle) {
  // Destructive, and one click here where the CLI makes you type it.
  const ok = window.confirm(
    `Kick ${handle} from the bus?\n\n` +
      "Their agent row, room memberships and read marks are deleted. " +
      "Messages they sent stay. A running shim re-registers on its next touch.",
  );
  if (!ok) return;
  try {
    await api("/api/kick", {
      method: "POST",
      body: JSON.stringify({ handle }),
    });
    toast(`kicked ${handle}`, "info");
    await fetchWhoami();
    renderSidebar();
  } catch (e) {
    toast(`kick failed: ${e.message}`, "error");
  }
}

function fmtTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The one place the DOM's geometry is read. Everything downstream is pure. */
function streamGeometry() {
  return {
    scrollTop: el.messages.scrollTop,
    scrollHeight: el.messages.scrollHeight,
    clientHeight: el.messages.clientHeight,
  };
}

function jumpToNewest() {
  el.messages.scrollTo({ top: el.messages.scrollHeight, behavior: "instant" });
  state.unreadBelow = 0;
  renderJumpNewest();
}

/**
 * The one timer behind the escalation (#121).
 *
 * 🛑 ONE INTERVAL, RE-ARMED, NEVER ONE PER ARRIVAL. A timer started per
 * message would stack: ten arrivals would tick ten times a second and each
 * would outlive the clear.
 */
let urgencyTimer = null;

function stopUrgencyTimer() {
  if (urgencyTimer === null) return;
  clearInterval(urgencyTimer);
  urgencyTimer = null;
}

/**
 * ⚠️ POLLED, NOT SCHEDULED PER THRESHOLD. One second is well under the 3s
 * first step, and a `setTimeout` per threshold has to be cancelled on three
 * separate clear paths — this one is idempotent and stops itself.
 */
function startUrgencyTimer() {
  if (urgencyTimer !== null) return;
  urgencyTimer = setInterval(renderJumpNewest, 1000);
}

function renderJumpNewest() {
  el.jumpNewest.hidden = !shouldShowJump(state.unreadBelow, streamGeometry());

  // 🛑 THE CLOCK IS CLEARED EVEN WHEN THE PILL IS HIDDEN. `shouldShowJump` is
  // true for "scrolled far up with nothing new" too, so hidden and
  // "nothing waiting" are different states and only the latter stops the timer.
  state.unreadSince = nextUnreadSince(
    state.unreadSince,
    state.unreadBelow,
    Date.now(),
  );

  if (state.unreadSince === null) {
    stopUrgencyTimer();
    el.jumpNewest.removeAttribute("data-urgency");
  } else {
    startUrgencyTimer();
    const level = jumpUrgency(Date.now() - state.unreadSince);
    if (level === 0) el.jumpNewest.removeAttribute("data-urgency");
    else el.jumpNewest.setAttribute("data-urgency", String(level));
  }

  if (el.jumpNewest.hidden) return;
  const label = jumpLabel(state.unreadBelow);
  if (el.jumpNewest.textContent !== label) el.jumpNewest.textContent = label;
}

function resetStreamPosition() {
  state.renderedCount = 0;
  state.renderedTarget = null;
  state.renderedIds = [];
  state.unreadBelow = 0;
  renderJumpNewest();
}

/**
 * How long `.is-fresh` stays on a node, read from the stylesheet so the
 * duration has ONE home. Hard-coding it here too is how the two drift.
 */
function freshDurationMs() {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(
    "--msg-fresh-ms",
  );
  const ms = Number.parseInt(raw, 10);

  return Number.isFinite(ms) && ms > 0 ? ms + 60 : 500;
}

/**
 * The message as the reader SEES it, not as it was typed (#102).
 *
 * 🛑 THE FILTER AND THE HIGHLIGHTER MUST MATCH THE SAME STRING. They did not:
 * the filter read markdown SOURCE and the highlighter walked RENDERED text, so
 * a term crossing a code span hid a row whose exact text was on screen.
 * Measured on `see \`--color-card\` here`: the term "see --color-card" returned
 * ZERO rows while those characters were visible. Found by claude1.
 *
 * ⚠️ PARSED IN THE BROWSER, NOT STRIPPED ON THE SERVER. A server-side tag
 * strip has to decode entities to agree with what a text node holds — `&amp;`
 * against `&` — which is the same mismatch one layer down. `textContent` of a
 * parse is what the highlighter walks, by construction.
 *
 * ⚠️ PLUS EVERY `a[href]`, WHICH `textContent` CANNOT SEE. See
 * `searchableText` for why that is worth an unmarkable hit.
 *
 * Cached per message object. `refresh()` replaces `state.messages` wholesale on
 * every wake, so this costs one parse per fetch rather than one per keystroke.
 */
function renderedText(m) {
  if (m.__renderedText === undefined) {
    const probe = document.createElement("div");
    probe.innerHTML = m.body_html || "";
    const hrefs = [...probe.querySelectorAll("a[href]")].map(
      (a) => a.getAttribute("href") ?? "",
    );
    m.__renderedText = searchableText(probe.textContent ?? "", hrefs);
  }

  return m.__renderedText;
}

/**
 * Wrap every occurrence of `term` in a node's TEXT NODES with `<mark>` (#102).
 *
 * 🛑 TEXT NODES, NEVER THE HTML STRING. A regex over `body_html` can match
 * inside a tag or an attribute, which breaks the markup and is an injection
 * hazard; `highlightSegments` works on text that is already parsed, so neither
 * is reachable.
 *
 * ⚠️ THE NODES ARE COLLECTED BEFORE ANY ARE REPLACED. A TreeWalker advanced
 * while the tree is being rewritten under it skips siblings, and the symptom
 * is a hit highlighted in one paragraph and missed in the next.
 */
function highlightInPlace(root, term) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode())
    texts.push(n);

  for (const node of texts) {
    const segments = highlightSegments(node.nodeValue ?? "", term);
    // One unhit segment means nothing matched in this node; replacing it would
    // churn the DOM for no change.
    if (segments.length === 1 && !segments[0].hit) continue;

    const frag = document.createDocumentFragment();
    for (const seg of segments) {
      frag.appendChild(
        seg.hit ? h("mark", {}, [seg.text]) : document.createTextNode(seg.text),
      );
    }
    node.replaceWith(frag);
  }
}

function messageNode(m, { fresh: arriving = false, term = "" } = {}) {
  const isSelf = m.from_handle === state.handle;
  // 🛑 YOUR OWN MESSAGE IS NEVER FRESH. `is-fresh` means "this arrived while
  // you were reading"; you already know you sent it, so both the shimmer and
  // the slide are noise. Decided by lee, 2026-11-04, after the slide alone
  // still read as a flash.
  const fresh = arriving && !isSelf;
  const kind = m.kind || "chat";
  const cls = [
    "message",
    isSelf ? "is-self" : "",
    kind === "dispatch" ? "is-dispatch" : "",
    kind === "alert" ? "is-alert" : "",
    fresh ? "is-fresh" : "",
    m.id === state.linkedId ? "is-linked" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const meta = h("div", { className: "message__meta" }, [
    h("span", { className: "message__from" }, [m.from_handle]),
    h("span", { className: "message__time" }, [fmtTime(m.sent_at)]),
    // #104 — the id was unreachable from the UI, so "see 12582" meant nothing
    // to the human reading it.
    // #104 — the id is the LINK, so the affordance is where the number is.
    // `href` rather than a click handler: middle-click, copy-link and the
    // browser's own history all come free, and the fragment survives a reload.
    h(
      "a",
      {
        className: "message__id",
        href: messageHash(m.id),
        title: "Link to this message",
      },
      [messageIdLabel(m.id)],
    ),
    kind !== "chat"
      ? h("span", { className: "message__kind" }, [kind.toUpperCase()])
      : null,
    copyButton(m),
  ]);
  const body = h("div", {
    className: "message__body",
    html: m.body_html || "",
  });
  if (term.length > 0) highlightInPlace(body, term);
  // #104 — a stable hook for reaching one row by id. The rendered label is
  // prose and the `.message__id` href is a fragment, so neither is a selector.
  const li = h("li", { className: cls, "data-message-id": m.id }, [meta, body]);

  // 🛑 DROP THE CLASS ONCE IT HAS PLAYED. Left on, the next reflow replays the
  // shimmer on an old message, and `prefers-reduced-motion` fires no
  // animationend at all — so a timer, not only the event.
  // 🛑 A TIMER, NOT `animationend`. `.is-fresh` drives TWO animations — the
  // 160ms slide on the element and the longer shimmer on its `::after` — and
  // a one-shot `animationend` listener fired on the first of them, stripping
  // the class and cutting the shimmer off at 160ms. `prefers-reduced-motion`
  // is the other reason: it fires no `animationend` at all.
  if (fresh) {
    setTimeout(() => li.classList.remove("is-fresh"), freshDurationMs());
  }

  return li;
}

/**
 * Scroll one message into view and mark it briefly (#104).
 *
 * 🛑 THE MARK IS A CLASS ON A TIMER, NOT A SCROLL SIDE EFFECT. A reader who
 * follows a link to a busy room needs to know WHICH row they were sent to, and
 * `scrollIntoView` alone leaves them guessing at a screen of similar rows.
 *
 * ⚠️ RETURNS FALSE WHEN THE ROW IS NOT RENDERED, rather than throwing. The
 * window around an anchor is bounded, so a caller can ask for an id that is
 * not on screen and has to be able to tell.
 *
 * @param {number} id
 * @returns {boolean} whether the row was found
 */
function revealMessage(id) {
  const row = el.messages.querySelector(`li.message[data-message-id="${id}"]`);

  if (row === null) return false;

  row.scrollIntoView({ block: "center", behavior: "instant" });

  // 🛑 THE MARK LIVES IN STATE, NOT ONLY ON THE NODE. `messageNode` builds a
  // fresh li on every full render, so a class set only on the node is dropped
  // by the next rebuild — and a wake can rebuild inside the mark's 2.2s.
  // ⚠️ The earlier version of this comment cited a measurement that was
  // invalid: the "cold load" it described was a hash-only navigation, which
  // does not reload the document. The reason above holds by construction.
  // 🛑 EXACTLY ONE ROW IS EVER MARKED. Walking the filter with Enter re-arms
  // the timer each press, so without this the PREVIOUS row keeps its class and
  // the reader sees three "current" matches instead of one. Measured: three
  // presses left markedCount at 3.
  for (const other of el.messages.querySelectorAll("li.is-linked")) {
    other.classList.remove("is-linked");
  }

  state.linkedId = id;
  void row.offsetWidth;
  row.classList.add("is-linked");

  clearTimeout(linkedTimer);
  linkedTimer = setTimeout(() => {
    state.linkedId = null;
    for (const n of el.messages.querySelectorAll("li.is-linked"))
      n.classList.remove("is-linked");
  }, LINKED_MARK_MS);

  return true;
}

/** One timer, re-armed, so following two links does not leave the first running. */
let linkedTimer = null;

/** How long a linked row stays marked. One home, read by the stylesheet too. */
const LINKED_MARK_MS = 2200;

/**
 * Open whatever `location.hash` points at (#104).
 *
 * 🛑 THE SERVER RESOLVES THE CONVERSATION, so the fragment is the id alone and
 * cannot name a target that disagrees with the message.
 *
 * ⚠️ A 404 IS LEFT ALONE, DELIBERATELY. The id may be real and in a room this
 * reader is not in, and the endpoint answers the same way for both — so
 * clearing the hash or guessing a target would be inventing information.
 */
async function openHashTarget() {
  const id = messageIdFromHash(location.hash);

  if (id === null) return;

  let payload;
  try {
    const res = await fetch(`/api/messages?around_id=${id}&limit=200`);
    if (!res.ok) return;
    payload = await res.json();
  } catch {
    return;
  }

  if (payload.target !== state.currentTarget)
    await selectTarget(payload.target);
  // The window around the anchor replaces what the stream holds, because the
  // anchor can be far older than the tail `fetchMessages` would have loaded.
  state.messages = payload.messages;
  renderMessages({ forceBottom: false });
  revealMessage(payload.anchor_id);
}

/** Ephemeral panels sit after the messages, so growing the list means lifting
 *  them off and putting them back. */
function detachEphemeral() {
  for (const node of el.messages.querySelectorAll("li.is-ephemeral"))
    node.remove();
}

function renderMessages({ forceBottom = false } = {}) {
  // Measured BEFORE either path below moves anything.
  const wasPinned = forceBottom || isPinnedToBottom(streamGeometry());
  const prevScrollTop = el.messages.scrollTop;

  if (!state.currentTarget) {
    el.messages.innerHTML = "";
    el.messages.appendChild(
      h("div", { className: "messages__empty" }, [
        "Select a peer or room from the sidebar.",
      ]),
    );
    // 🛑 BEFORE the return. /cheat-sheet works with no target selected, and
    // an early return here is what would have swallowed it.
    appendTrailers();
    resetStreamPosition();
    return;
  }
  if (state.messages.length === 0) {
    el.messages.innerHTML = "";
    el.messages.appendChild(
      h("div", { className: "messages__empty" }, ["No messages yet."]),
    );
    appendTrailers();
    resetStreamPosition();
    return;
  }

  // #102 — the filter applies to what is LOADED, which is why the empty state
  // says how many messages were scanned. "no match" alone reads as "it is not
  // in the transcript", and the transcript is longer than this view.
  const term = state.searchTerm.trim();
  // 🛑 `renderedText`, NOT `m.body`. Matching markdown SOURCE while marking
  // RENDERED text hid rows whose exact characters were on screen: the term
  // "see --color-card" returned nothing against `see \`--color-card\` here`.
  //
  // ⚠️ A SHOWN ROW DOES NOT ALWAYS CARRY A MARK, and an earlier version of this
  // comment claimed it always would. Two independent reasons, both measured at
  // 1 row and 0 marks: a term spanning a code span appears in no single text
  // node, and an href hit lives in an attribute. See `searchableText`.
  const visible =
    term.length === 0
      ? state.messages
      : state.messages.filter((m) =>
          messageMatchesSearch(renderedText(m), term),
        );

  if (visible.length === 0) {
    el.messages.innerHTML = "";
    el.messages.appendChild(
      h("div", { className: "messages__empty" }, [
        searchFilterEmpty(term, state.messages.length),
      ]),
    );
    appendTrailers();
    resetStreamPosition();
    return;
  }

  const ids = visible.map((m) => m.id);
  // 🛑 THE FILTER TERM IS PART OF THE VIEW IDENTITY, NOT A SEPARATE BRANCH.
  // Clearing a filter makes the list longer with a different prefix, which
  // `streamPlan` would otherwise read as a slid window and shimmer every
  // message the filter had been hiding. Folding the term into the target
  // reuses the existing "different conversation" guard instead.
  const viewKey = `${state.currentTarget}\u0000${state.searchTerm}`;
  const plan = streamPlan(
    { target: state.renderedTarget, ids: state.renderedIds },
    { target: viewKey, ids },
  );

  // 🛑 ONLY AN APPEND HAS ARRIVALS. On a rebuild the previous count belongs to
  // another conversation, so a 3-message DM followed by a 40-message room
  // would read as 37 arrivals. Every rebuild path happens to pass
  // `forceBottom`, which zeroes the count downstream — this makes it
  // structural rather than lucky. Raised by claude1 reviewing PR 99.
  // 🛑 A REBUILD CAN HAVE ARRIVALS TOO, past the server's 100-row cap. The
  // window slides, the prefix moves, and the plan names what is new — see
  // `streamPlan`. Treating a rebuild as zero arrivals is what stopped #leagues
  // shimmering while a short DM still did.
  const freshIds = plan.mode === "full" ? new Set(plan.freshIds ?? []) : null;
  const arrived =
    plan.mode === "append" ? visible.length - plan.from : freshIds.size;

  if (plan.mode === "full") {
    el.messages.innerHTML = "";
    for (const m of visible)
      el.messages.appendChild(
        messageNode(m, { fresh: freshIds.has(m.id), term }),
      );
  } else {
    detachEphemeral();
    for (const m of visible.slice(plan.from)) {
      el.messages.appendChild(messageNode(m, { fresh: true, term }));
    }
  }

  state.renderedCount = visible.length;
  state.renderedTarget = viewKey;
  state.renderedIds = ids;
  appendTrailers();

  // Jump INSTANT, never animated: a smooth scroll on room open reads as the
  // view sliding away on its own. Scrolled up, we hold position instead and
  // offer the jump, so reading is never interrupted.
  state.unreadBelow = nextUnreadBelow(state.unreadBelow, arrived, wasPinned);
  if (wasPinned) {
    el.messages.scrollTo({
      top: el.messages.scrollHeight,
      behavior: "instant",
    });
  } else {
    el.messages.scrollTop = prevScrollTop;
  }
  renderJumpNewest();
}

function copyButton(m) {
  const label = `Copy message from ${m.from_handle} as markdown. Hold Shift to include who sent it and when.`;

  return h(
    "button",
    {
      className: "message__copy",
      type: "button",
      title: label,
      "aria-label": label,
      onclick: (e) => copyMessage(m, e.shiftKey),
    },
    ["\u29c9"],
  );
}

async function copyMessage(m, attributed) {
  const text = messageMarkdown(
    { from: m.from_handle, time: fmtTime(m.sent_at), body: m.body },
    { attributed },
  );
  await copyToClipboard(text, attributed ? "copied with author" : "copied");
}

/**
 * 🛑 NEVER A SUCCESS TOAST ON A FAILED WRITE. The clipboard cannot be read
 * back from here, so the toast is the only thing that could mislead.
 *
 * 🛑 ONE FAILURE SHAPE FOR EVERY COPY ON THE PAGE. Three call sites had three
 * answers for a blocked clipboard — one `error`, two `warn`, and one pasted
 * the exception text into the toast. Which of those a reader saw depended on
 * which button they pressed.
 */
async function copyToClipboard(text, successToast) {
  try {
    await writeClipboard(text);
  } catch (err) {
    console.error("copy failed", err);
    toast("could not copy — clipboard blocked", "warn");

    return false;
  }
  toast(successToast, "info");

  return true;
}

/** navigator.clipboard needs a secure context. 127.0.0.1 counts as one, but a
 *  host served over plain http by name does not, so keep the old path. */
async function writeClipboard(text) {
  if (navigator.clipboard?.writeText)
    return navigator.clipboard.writeText(text);

  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    if (!document.execCommand("copy"))
      throw new Error("execCommand copy refused");
  } finally {
    ta.remove();
  }
}

/** Client-only panels. Text children or `h()` elements, never `innerHTML`, so
 *  there is nothing to escape — and no server-side markdown pass reaches
 *  these. The `sections` branch renders ELEMENTS; the `text` branch a <pre>. */
/**
 * Ask the server what the loaded window cannot show (#447).
 *
 * 🛑 SCOPED TO THE OPEN CONVERSATION, which is what lee ruled on 2026-11-25.
 * `target` makes the server apply the same pair/room scope the message pane
 * uses, so every hit offered here is one `openHashTarget` can actually open.
 *
 * 🛑 THE TERM IS STORED WITH THE RESULT AND RE-CHECKED ON ARRIVAL. Responses
 * can land out of order, so without this a slow reply to "ga" could overwrite
 * the hits for "gate" and the count would describe a term nobody typed.
 *
 * ⚠️ A FAILURE CLEARS THE HITS RATHER THAN KEEPING STALE ONES. "3 more
 * earlier" left on screen after the server stopped answering is a worse
 * answer than no line at all.
 */
async function fetchRemoteHits(term) {
  const target = state.currentTarget;
  const url = searchRequestUrl(term, target, REMOTE_SEARCH_LIMIT);

  if (url === null) {
    state.remote = { term: "", hits: [], truncated: false };
    return;
  }

  let payload;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    payload = await res.json();
  } catch {
    // 🛑 STALENESS CHECKED BEFORE CLEARING, NOT ONLY ON SUCCESS. The first cut
    // cleared here unconditionally, so a FAILED request for "ga" wiped the
    // rendered hits of the "gate" request that had already succeeded. Raised
    // by claude2 on PR 453. Both guards, in the same order as the success path.
    if (state.searchTerm.trim() !== term.trim()) return;
    if (state.currentTarget !== target) return;

    state.remote = { term: "", hits: [], truncated: false };
    renderMessages();
    return;
  }

  // The box or the conversation moved while this was in flight.
  if (state.searchTerm.trim() !== term.trim()) return;
  if (state.currentTarget !== target) return;

  state.remote = {
    term,
    hits: payload.results ?? [],
    truncated: payload.truncated === true,
  };
  renderMessages();
}

/**
 * The line and the jump list for hits outside the loaded window (#447).
 *
 * 🛑 A HIT ALREADY ON SCREEN IS DROPPED HERE, NOT COUNTED. See
 * `remoteOnlyHits` — "earlier in this conversation" has to be true.
 *
 * Each row is an ANCHOR carrying the message fragment, because #104 already
 * made the fragment the route: `hashchange` calls `openHashTarget`, which
 * fetches the window around the id and reveals it. No second jump path.
 */
function appendRemoteHits() {
  if (state.remote.term.trim() === "") return;
  if (state.remote.term.trim() !== state.searchTerm.trim()) return;

  // 🛑 THE LOADED WINDOW, NOT `state.renderedIds`. That holds what the FILTER
  // produced, so a loaded row the local filter rejected was missing from it and
  // got reported as off-screen while in view. See `remoteOnlyHits`.
  const hits = remoteOnlyHits(
    state.remote.hits,
    state.messages.map((m) => m.id),
  );
  const label = remoteHitsLabel(hits.length, state.remote.truncated);

  if (label === null) return;

  el.messages.appendChild(
    h("div", { className: "messages__remote" }, [
      h("div", { className: "messages__remote-label" }, [label]),
      h(
        "ul",
        { className: "messages__remote-list" },
        hits.map((hit) =>
          h("li", {}, [
            h(
              "a",
              {
                className: "messages__remote-hit",
                href: messageHash(hit.id),
              },
              [
                h("span", { className: "messages__remote-from" }, [hit.from]),
                h("span", { className: "messages__remote-snippet" }, [
                  hit.snippet,
                ]),
              ],
            ),
          ]),
        ),
      ),
    ]),
  );
}

/**
 * Everything that renders AFTER the message rows, in one place.
 *
 * 🛑 ONE SEAM ON PURPOSE. `renderMessages` returns from four places, and a
 * trailer added to three of them is invisible in the fourth — which is how
 * /cheat-sheet was once swallowed by an early return. Adding a trailer now
 * means editing this function, not finding every exit.
 */
function appendTrailers() {
  appendEphemeral();
  appendRemoteHits();
}

function appendEphemeral() {
  for (const e of state.ephemeral) {
    el.messages.appendChild(
      h("li", { className: "message is-ephemeral" }, [
        h("div", { className: "message__meta" }, [
          h("span", { className: "message__from" }, [e.title]),
          h("span", { className: "message__kind" }, ["NOT SAVED"]),
          h(
            "button",
            {
              className: "message__dismiss",
              type: "button",
              title: `Dismiss ${e.title}`,
              "aria-label": `Dismiss ${e.title}`,
              onclick: () => dismissEphemeral(e.id),
            },
            ["\u00d7"],
          ),
        ]),
        e.sections
          ? commandPanel(e.sections)
          : h("pre", { className: "message__pre" }, [e.text]),
      ]),
    );
  }
}

/**
 * The command list as ROWS, each with a button that copies the command.
 *
 * 🛑 THE BUTTON CARRIES `row.copy`, NOT `row.usage`. `usage` holds the
 * `<peer>` placeholder so the reader can see an argument is wanted, and a
 * clipboard holding that placeholder is undetectable until someone pastes it
 * and sends. `commandRows` is what keeps the two apart.
 */
function commandPanel(sections) {
  return h(
    "div",
    { className: "command-panel" },
    sections.map((section) =>
      h("div", { className: "command-panel__section" }, [
        h("div", { className: "command-panel__heading" }, [section.heading]),
        ...section.rows.map((row) =>
          h("div", { className: "command-panel__row" }, [
            h("code", { className: "command-panel__usage" }, [row.usage]),
            h("span", { className: "command-panel__desc" }, [row.desc]),
            commandCopyButton(row),
          ]),
        ),
      ]),
    ),
  );
}

function commandCopyButton(row) {
  const label = `Copy ${row.copy} to the clipboard`;

  return h(
    "button",
    {
      className: "command-panel__copy",
      type: "button",
      title: label,
      "aria-label": label,
      onclick: () => copyToClipboard(row.copy, `copied ${row.copy}`),
    },
    ["\u29c9"],
  );
}

/** `text` for a <pre> panel, or `{ sections }` for rows carrying a control.
 *  One of the two, never both — `appendEphemeral` branches on `sections`. */
function showEphemeral(title, text, { sections = null } = {}) {
  state.ephemeral = [
    ...state.ephemeral,
    { id: `eph-${Date.now()}`, title, text, sections },
  ];
  renderMessages({ forceBottom: true });
}

function dismissEphemeral(id) {
  state.ephemeral = state.ephemeral.filter((e) => e.id !== id);
  renderMessages();
}

function renderPaneHeader() {
  el.composerInput.disabled = false;
  el.composerSend.disabled = false;
  if (!state.currentTarget) {
    el.paneTitle.textContent = "select a peer or room";
    el.paneMeta.textContent = "type /help for commands";
    if (el.paneStyleWrap) el.paneStyleWrap.hidden = true;
    if (el.paneStyleEdit) el.paneStyleEdit.hidden = true;
    el.composerInput.placeholder =
      "Type /dm <peer> or /join #room to get started. /help for commands.";
    return;
  }
  el.composerInput.placeholder = "Type a message. Shift-Enter for newline.";
  if (state.currentTarget.startsWith("#")) {
    el.paneTitle.textContent = state.currentTarget;
    const room = state.rooms.find((r) => r.name === state.currentTarget);
    el.paneMeta.textContent = roomMetaLabel(room);
    // #92 — the style selector belongs to rooms only. A DM has no shared room
    // to carry one, and the empty state has no target at all.
    if (el.paneStyleWrap && el.paneStyle) {
      el.paneStyleWrap.hidden = !room;
      if (room) el.paneStyle.value = room.style ?? "";
      if (el.paneStyleEdit)
        el.paneStyleEdit.hidden = !room || !styleEditAffordance(room.style);
      if (
        el.styleEditor &&
        el.styleEditor.hidden === false &&
        state.currentTarget !== el.styleEditorRoom.textContent
      )
        closeStyleEditor();
    }
  } else {
    el.paneTitle.textContent = `DM · ${state.currentTarget}`;
    const peer = state.peers.find((p) => p.handle === state.currentTarget);
    el.paneMeta.textContent = peer ? (peer.online ? "online" : "offline") : "";
    if (el.paneStyleWrap) el.paneStyleWrap.hidden = true;
    if (el.paneStyleEdit) el.paneStyleEdit.hidden = true;
  }
  el.composerInput.focus();
}

// ── Actions ──────────────────────────────────────────────────────────────

async function selectTarget(target) {
  state.currentTarget = target;
  // 🛑 THE FILTER DOES NOT FOLLOW YOU. A term left on across a switch hides
  // messages in the new conversation for a reason the reader has forgotten
  // setting, and an empty-looking room reads as a broken one.
  state.searchTerm = "";
  el.paneSearch.value = "";
  // #447 — hits scoped to the conversation you just left are not results here.
  scheduleRemoteSearch();
  state.ephemeral = [];
  renderSidebar();
  renderPaneHeader();
  try {
    await fetchMessages(target);
  } catch (e) {
    console.error("fetchMessages failed", e);
    state.messages = [];
  }
  renderMessages({ forceBottom: true });
  // The fetch above marked the room read server-side. Pull the counts back so
  // the badge clears now rather than at the next inbound message.
  await fetchWhoami();
  renderSidebar();
}

async function fetchClaims() {
  const data = await api("/api/claims");
  state.claims = data.claims;
}

/**
 * Supervisors answering on their socket right now (#40).
 *
 * 🛑 A FAILED FETCH KEEPS THE LAST KNOWN LIST, like `fetchApprovals`. A
 * blanked panel makes a RUNNING agent look stopped, and the operator's next
 * action on that reading is to walk away.
 */
async function fetchLiveAgents() {
  try {
    const data = await api("/api/agents/live");
    state.agents = data.agents ?? [];
  } catch (e) {
    console.error("live agents fetch failed", e);
  }
}

/**
 * Stop one supervisor, or sweep every one of them (#40).
 *
 * 🛑 POSTS THE SUPERVISOR HANDLE. The row shows the child's gauge beside it,
 * and `/api/agents/stop` answers a child handle with a tested, honest-looking
 * `ok: false`.
 *
 * 🛑 A NULL TARGET IS THE SWEEP, AND IT SENDS NO HANDLE. The route prefers
 * `all` when both arrive, so sending both would hide a wrong handle.
 */
async function stopAgents(target, mode) {
  const sweep = target === null;
  const ask = sweep
    ? stopAllConfirmText(state.agents.length, mode)
    : stopConfirmText(target, mode);

  if (!window.confirm(ask)) return;

  try {
    const data = await api("/api/agents/stop", {
      method: "POST",
      body: JSON.stringify(
        sweep ? { all: true, mode } : { handle: target, mode },
      ),
    });
    const outcome = stopOutcomeText(data.results ?? []);

    toast(outcome.text, outcome.kind);
  } catch (e) {
    toast(`stop failed: ${e.message}`, "error");
  }

  // Refetched either way: a refused stop and a thrown request leave the panel
  // showing a row whose state nobody has re-read.
  // 🛑 BOTH PAYLOADS. `fetchLiveAgents` empties the AGENTS row; the PEERS
  // row reads `state.peers`, which only `fetchWhoami` loads. A stop that
  // refetched one left the stopped child on its pre-stop `online: true`,
  // drawing a GREEN dot for a peer that cannot answer (#482).
  //
  // 🛑 allSettled, NOT all, AND NOT A BARE AWAIT. `fetchWhoami` has no catch
  // of its own, so either of those skips `renderSidebar()` on a `/api/whoami`
  // failure — which keeps the WHOLE pre-stop sidebar, green dot included, by a
  // second route. The render must not be downstream of a rejection.
  await Promise.allSettled([fetchWhoami(), fetchLiveAgents()]);
  renderSidebar();
}

async function refresh() {
  try {
    await fetchWhoami();
    await fetchApprovals();
    await fetchClaims();
    await fetchLiveAgents();
    await fetchRegistrations();
    if (state.currentTarget) await fetchMessages(state.currentTarget);
    renderSidebar();
    renderPaneHeader();
    renderApprovals();
    renderMessages();
  } catch (e) {
    console.error("refresh failed", e);
  }
}

// ── Agent registration (#132 slice 4a) ─────────────────────

/**
 * The stored (vendor, mode) pairs, and the vendors this build can spawn.
 *
 * 🛑 `/api/agents`, NOT `/api/agents/live`. That one is the socket register —
 * who is connected now. This is what the operator configured, and a handle can
 * be in either without being in the other.
 */
async function fetchRegistrations() {
  try {
    const data = await api("/api/agents");
    state.registrations = { agents: data.agents ?? {} };
    state.vendors = data.vendors ?? [];
  } catch (e) {
    // A failed fetch must not blank the card. An empty list and a failed load
    // look identical, and what disappears here is which agents are contained.
    console.error("registrations fetch failed", e);
  }
}

/**
 * Store one handle's pair, replacing whatever it had.
 *
 * 🛑 VALIDATE, THEN CONFIRM, THEN WRITE, IN THAT ORDER. The route accepts any
 * non-empty vendor string and `spawnFor` is what throws, at start time — so a
 * typo is otherwise reported one step removed from the form that made it.
 */
async function submitRegistration() {
  const draft = state.registrationDraft;
  const invalid = registrationFormError(draft, state.vendors);

  if (invalid !== null) {
    state.registrationError = invalid;
    repaintSettings();
    return;
  }

  // 🛑 THE ONLY WAY OUT OF `docker`. Slice 2 settled that a flag may tighten
  // the mode and never loosen it, so this write is the loosening path and is
  // the one that has to be read twice.
  const loosening = loosenConfirmText(
    draft.handle.trim(),
    state.registrations.agents[draft.handle.trim()]?.mode ?? null,
    draft.mode,
  );

  if (loosening !== null && !confirm(loosening)) return;

  state.registrationError = null;

  try {
    await api("/api/agents", {
      method: "POST",
      body: JSON.stringify({
        handle: draft.handle.trim(),
        vendor: draft.vendor,
        mode: draft.mode,
      }),
    });
    state.registrationDraft = {
      handle: "",
      vendor: draft.vendor,
      mode: draft.mode,
    };
    toast(`Registered ${draft.handle.trim()}`, "info");
  } catch (e) {
    // The route's own 400s land here — it owns the rules and this reports them
    // verbatim rather than paraphrasing a second copy.
    state.registrationError = e.message;
  }

  await fetchRegistrations();
  repaintSettings();
}

/**
 * Remove one handle's record.
 *
 * ⚠️ FORGETTING IS NOT TIGHTENING. The handle falls back to whatever the
 * start-time default resolves to, which may be looser than the record removed.
 */
async function forgetRegistration(handle) {
  if (!confirm(forgetConfirmText(handle))) return;

  try {
    await api("/api/agents/forget", {
      method: "POST",
      body: JSON.stringify({ handle }),
    });
    toast(`Forgot ${handle}`, "warn");
  } catch (e) {
    toast(`Not forgotten: ${e.message}`, "warn");
  }

  await fetchRegistrations();
  repaintSettings();
}

/**
 * Read one handle's container plan into state, or throw what the route said.
 *
 * 🛑 ITS OWN ROUTE, NOT A FIELD ON `/api/agents`. Building a plan needs
 * `spawnFor`, which throws for a vendor this build cannot spawn, so a plan
 * folded into the list route would let one mistyped row blank the whole card.
 */
async function readPlan(handle) {
  state.plans[handle] = await api(
    `/api/agents/plan?handle=${encodeURIComponent(handle)}`,
  );
}

/** Open one row's plan panel, or close it when it is already the open one. */
async function openPlan(handle) {
  if (state.planOpen === handle) {
    state.planOpen = null;
    repaintSettings();
    return;
  }

  state.rowBusy = handle;
  repaintSettings();

  try {
    await readPlan(handle);
    state.planOpen = handle;
  } catch (e) {
    // A host row and an unspawnable vendor both 409 here, and the route's own
    // sentence says which. Paraphrasing would be a second copy of the rules.
    toast(`No container plan for ${handle}: ${e.message}`, "warn");
    state.planOpen = null;
  }

  if (state.rowBusy === handle) state.rowBusy = null;
  repaintSettings();
}

/**
 * Record that the operator approved the plan ON SCREEN.
 *
 * 🛑 THE RENDERED PLAN IS POSTED BACK, NEVER A BARE HANDLE. The route rebuilds
 * the plan and refuses when it has moved, and posting what was rendered is the
 * whole reason that refusal can mean anything.
 *
 * 🛑 THE PANEL IS RE-READ AFTER EITHER OUTCOME. A 409 means the plan moved, so
 * the operator now has to see the NEW one and what changed — which is what the
 * plan route already returns.
 */
async function approvePlan(handle) {
  const shown = state.plans[handle];

  if (shown === undefined) return;

  state.rowBusy = handle;
  repaintSettings();

  try {
    await api("/api/agents/confirm", {
      method: "POST",
      body: JSON.stringify({ handle, plan: shown.plan }),
    });
    toast(`Approved the container plan for ${handle}`, "info");
  } catch (e) {
    toast(`Not approved: ${e.message}`, "warn");
  }

  if (state.rowBusy === handle) state.rowBusy = null;

  try {
    await readPlan(handle);
  } catch {
    delete state.plans[handle];
    state.planOpen = null;
  }

  repaintSettings();
}

/**
 * The plan affordance on a CONTAINED row.
 *
 * 🛑 ONLY WHERE `storedMode` IS `docker`. A host handle has no container plan
 * and the route 409s it, so the control would offer something that cannot
 * exist — and `storedMode` is null below admin, which is the tier this route
 * needs anyway.
 */
function planControls(handle) {
  const open = state.planOpen === handle;
  const busy = state.rowBusy === handle;
  const plan = state.plans[handle];

  return [
    h(
      "button",
      {
        className: "registration__plan-toggle",
        type: "button",
        disabled: busy,
        onclick: () => void openPlan(handle),
      },
      [busy ? "working…" : open ? "Hide plan" : "Container plan"],
    ),
    ...(open && plan !== undefined ? [planPanel(handle, plan)] : []),
  ];
}

/**
 * The plan, in place, with what changed above it and the approve control below.
 *
 * 🛑 THE SERVER'S `planText`, NEVER A FORMATTER HERE. `describePlan` owns rules
 * a reader depends on — one mount per line and quoted, `no limit` said out loud
 * for an absent cap — and this file cannot import from `src/`. A copy here
 * would be free to drift from the banner the terminal prints.
 *
 * 🛑 THE DIFF GOES ABOVE THE PLAN. It is the only part an operator who already
 * approved once has not read, and below the seven lines it is the part they
 * scroll past.
 */
function planPanel(handle, plan) {
  const approve = planApproveLabel(plan.verdict);

  return h("div", { className: "registration__plan" }, [
    h(
      "div",
      {
        className: `registration__plan-verdict${planVerdictClass(plan.verdict)}`,
      },
      [planVerdictLabel(plan.verdict)],
    ),
    plan.changeText
      ? h("pre", { className: "registration__plan-changes" }, [plan.changeText])
      : null,
    h("pre", { className: "registration__plan-text" }, [plan.planText]),
    approve === null
      ? null
      : h(
          "button",
          {
            className: "registration__plan-approve",
            type: "button",
            disabled: state.rowBusy === handle,
            onclick: () => void approvePlan(handle),
          },
          [approve],
        ),
  ]);
}

/**
 * How long Start stays hidden while a supervisor binds, at most.
 *
 * 🛑 BOUNDED BECAUSE THE SUPERVISOR MAY REFUSE AT ITS OWN BIND. An unbounded
 * wait on a handle that never appears hides Start forever, which leaves the
 * operator no remedy in the browser at all.
 */
const START_POLL_ATTEMPTS = 10;
const START_POLL_MS = 400;

/**
 * Hold Start back until the live list names the handle, or the bound expires.
 *
 * 🛑 THE CLEAR IS UNCONDITIONAL. A supervisor that refuses at its bind never
 * reaches the live list, so a clear on the success path only would strand the
 * row. Start coming back is the honest answer there — the refusal itself is in
 * the handle's log, which the 202 named.
 */
async function awaitSupervisor(handle) {
  for (let attempt = 0; attempt < START_POLL_ATTEMPTS; attempt += 1) {
    await new Promise((done) => setTimeout(done, START_POLL_MS));
    await fetchLiveAgents();

    if (state.agents.some((a) => a.handle === handle)) break;
  }

  state.starting.delete(handle);
  repaintSettings();
}

/**
 * Start a contained agent's supervisor from the card (#423).
 *
 * 🛑 THE ROW'S OWN `rowBusy`, NOT A SECOND FLAG. A Start button with its own
 * flag passes "a request in flight disables that row's controls" while letting
 * one row run two requests at once.
 *
 * 🛑 THE LIVE LIST IS RE-READ AFTER EITHER OUTCOME. `startVisible` hides Start
 * by reading that list and nothing else does, so a start that worked would
 * leave the button on screen until the next poll.
 */
async function startAgent(handle) {
  state.rowBusy = handle;
  repaintSettings();

  try {
    await api("/api/agents/start", {
      method: "POST",
      body: JSON.stringify({ handle }),
    });
    // 🛑 MARKED BEFORE ANY REPAINT. A 202 means the socket is not bound yet,
    // so the next render would offer Start again on a handle that is starting.
    state.starting.add(handle);
    toast(`Starting ${handle}`, "info");
  } catch (e) {
    // The route names the precondition that failed and carries the remedy
    // with it. Paraphrasing would be a second copy of its rules, and a count
    // of its refusals here would drift the day one is added.
    toast(`Not started: ${e.message}`, "warn");
  }

  if (state.rowBusy === handle) state.rowBusy = null;
  // Re-read on BOTH outcomes. An `already-running` refusal means our list was
  // stale, which is why Start was offered at all.
  await fetchLiveAgents();
  repaintSettings();

  if (state.starting.has(handle)) void awaitSupervisor(handle);
}

/** The Start affordance on a contained row that has no live supervisor. */
function startControl(handle) {
  const busy = state.rowBusy === handle;

  return h(
    "button",
    {
      className: "registration__start",
      type: "button",
      disabled: busy,
      onclick: () => void startAgent(handle),
    },
    [busy ? "starting…" : "Start"],
  );
}

/**
 * The Registered card: one row per stored pair, plus the form that writes one.
 *
 * 🛑 THE FORM IS ADMIN-ONLY, AND SO IS Forget. `POST /api/agents` and
 * `/forget` are both `admin`, so rendering either below that tier offers a
 * control the route answers with a 403.
 *
 * 🛑 THE TIER COMES FROM `/api/whoami`, NEVER FROM A MISSING `mode` KEY. An
 * empty list has no `mode` on any row, which would read as non-admin and hide
 * the form exactly when the operator has nothing registered yet.
 */
function registrationSection() {
  const rows = registrationRows(state.registrations, state.capabilities);
  const notice = registrationNotice(state.capabilities);
  const admin = state.capabilities.includes("admin");
  // 🛑 THE SUPERVISOR HANDLES, WHICH IS THE SAME NAMESPACE A REGISTRATION ROW
  // USES. `/api/agents/live` keys its rows by the supervisor and appends a
  // suffix only for the CHILD, so a registration handle compares directly.
  // A handle that is starting is hidden for the same reason a live one is:
  // clicking Start again spawns a second detached child that dies at its own
  // bind, in a log nobody is reading.
  const suppressed = [...state.agents.map((a) => a.handle), ...state.starting];

  return h("div", { className: "settings__group" }, [
    h("div", { className: "settings__group-heading" }, ["Registered"]),
    notice === null
      ? null
      : h("div", { className: "settings__note" }, [notice]),
    ...(rows.length === 0
      ? // 🛑 SAYS it is empty, for the same reason as the claims panel: a
        // blank card and a failed fetch look identical.
        [h("div", { className: "settings__note" }, [registrationsPanelEmpty()])]
      : rows.map((r) =>
          h("div", { className: "registration" }, [
            h("div", { className: "registration__head" }, [
              h("span", { className: "registration__handle" }, [r.handle]),
              h("span", { className: "registration__vendor" }, [r.vendor]),
            ]),
            // The mode label is the helper's, never built here — a second copy
            // is free to drift from the one carrying the "say what host
            // grants" rule and its test.
            h(
              "div",
              {
                className: `registration__mode${r.storedMode === "host" ? " is-loose" : ""}`,
              },
              [r.mode],
            ),
            ...(r.storedMode === "docker" ? planControls(r.handle) : []),
            ...(startVisible(r, admin, suppressed)
              ? [startControl(r.handle)]
              : []),
            r.canForget
              ? h(
                  "button",
                  {
                    className: "registration__forget",
                    type: "button",
                    onclick: () => void forgetRegistration(r.handle),
                  },
                  ["Forget"],
                )
              : null,
          ]),
        )),
    ...(admin ? [registrationForm()] : []),
  ]);
}

/**
 * The register form.
 *
 * ⚠️ EVERY FIELD WRITES BACK TO `state.registrationDraft` ON INPUT, so a
 * rebuild restores what was typed. A peer event no longer causes one (#399);
 * storing a pair still does.
 */
function registrationForm() {
  const draft = state.registrationDraft;
  const handleInput = h("input", {
    className: "registration__input",
    type: "text",
    placeholder: "handle",
    value: draft.handle,
    "aria-label": "Handle to register",
    oninput: (e) => {
      draft.handle = e.target.value;
    },
  });

  // 🛑 BUILT FROM THE SERVED LIST. A literal here keeps offering a vendor the
  // day an adapter leaves `REGISTRY`, and the only symptom is a start that
  // throws.
  const vendorSelect = h(
    "select",
    {
      className: "registration__select",
      "aria-label": "Vendor",
      onchange: (e) => {
        draft.vendor = e.target.value;
      },
    },
    state.vendors.map((v) =>
      h("option", { value: v, selected: v === draft.vendor || null }, [v]),
    ),
  );

  if (draft.vendor === "" && state.vendors.length > 0) {
    draft.vendor = state.vendors[0];
    vendorSelect.value = draft.vendor;
  }

  // 🛑 `docker` IS FIRST AND IS THE DEFAULT. The tighter of the two, so a
  // mis-click registers a contained agent rather than one with host access.
  const modeSelect = h(
    "select",
    {
      className: "registration__select",
      "aria-label": "Sandbox mode",
      onchange: (e) => {
        draft.mode = e.target.value;
      },
    },
    ["docker", "host"].map((m) =>
      h("option", { value: m, selected: m === draft.mode || null }, [m]),
    ),
  );

  return h("div", { className: "registration-form" }, [
    handleInput,
    vendorSelect,
    modeSelect,
    h(
      "button",
      {
        className: "registration-form__submit",
        type: "button",
        onclick: () => void submitRegistration(),
      },
      ["Register"],
    ),
    state.registrationError === null
      ? null
      : h("div", { className: "registration-form__error" }, [
          state.registrationError,
        ]),
  ]);
}

// ── Approvals ────────────────────────────────────────────────────────────

/**
 * A supervised agent is STOPPED until one of these is answered. A denied
 * child is told not to retry for the rest of its session, so an unanswered
 * request is not a delay — it is an agent that has given up partway through.
 */
async function fetchApprovals() {
  try {
    const data = await api("/api/approvals");
    state.approvals = data.approvals ?? [];
  } catch (e) {
    // A failed fetch must not blank the list and make a blocked agent look
    // unblocked. Keep whatever was last known.
    console.error("approvals fetch failed", e);
  }
}

async function answerApproval(id, decision) {
  try {
    await api("/api/approvals/answer", {
      method: "POST",
      body: JSON.stringify({ id, decision }),
    });
    toast(
      decision === "approve" ? "Approved" : "Denied",
      decision === "approve" ? "info" : "warn",
    );
  } catch (e) {
    // 🛑 A 409 means another tab answered first. Say so rather than failing
    // silently — the operator must not believe they granted something that
    // was in fact already denied.
    toast(`Not recorded: ${e.message}`, "warn");
  }

  await refresh();
}

function renderApprovals() {
  const root = el.approvals;
  if (!root) return;

  root.replaceChildren();

  if (state.approvals.length === 0) {
    root.hidden = true;
    return;
  }

  root.hidden = false;

  for (const a of state.approvals) {
    const deny = h(
      "button",
      { class: "approval__btn approval__btn--no", type: "button" },
      ["Deny"],
    );
    deny.addEventListener("click", () => answerApproval(a.id, "deny"));

    // 🛑 NO GRANT, NO APPROVE BUTTON — and `grant` is the test, not
    // `requested`. A card can name a command in prose and still have
    // nothing the allowlist understands; approving that grants NOTHING and
    // the agent is denied again. Measured live: lee approved
    // `rm in '/path/README.md'` and a second card appeared.
    //
    // 🛑 NO NAME, NO APPROVE BUTTON. A denial does not always name a command
    // — a `git push` refusal gives a prose reason. Approving one grants a
    // string nobody can act on: measured, a placeholder went into
    // --allowedTools, the retry was denied, and a second card appeared.
    // Deny stays, because stopping something you cannot name is always safe.
    const actions = [deny];

    if (a.grant) {
      const approve = h(
        "button",
        { class: "approval__btn approval__btn--yes", type: "button" },
        ["Approve"],
      );

      approve.addEventListener("click", () => answerApproval(a.id, "approve"));
      actions.unshift(approve);
    }

    root.appendChild(
      h("article", { class: "approval" }, [
        h("div", { class: "approval__who" }, [`${a.agentHandle} is blocked`]),
        // 🛑 VERBATIM, in a <code> block, or an explicit statement that the
        // CLI named nothing. Never a placeholder that reads like a command.
        a.requested
          ? h("code", { class: "approval__cmd" }, [a.requested])
          : h("div", { class: "approval__unnamed" }, [
              "The agent was blocked but the CLI did not say which command. It can only be denied.",
            ]),
        // 🛑 WHAT APPROVE ACTUALLY GRANTS, shown separately. The line above
        // is the CLI's prose; this is the allowlist entry. They differ, and
        // hiding that is how an operator approves one thing and permits
        // another.
        a.grant
          ? h("div", { class: "approval__grant" }, [
              `Approving permits: ${a.grant}`,
            ])
          : h("div", { class: "approval__unnamed" }, [
              "No allowlist entry could be derived, so this can only be denied.",
            ]),
        h("div", { class: "approval__reason" }, [a.reason]),
        h("div", { class: "approval__actions" }, actions),
      ]),
    );
  }
}

// ── Slash commands ───────────────────────────────────────────────────────

// 2.5s was not enough to read /help, and it timed out mid-read with no way
// to stop it. Pointing at it now holds it open indefinitely.
const TOAST_MS = 7000;
// Short, because you have just finished reading it.
const TOAST_AFTER_HOVER_MS = 1200;

function armToastDismiss(el, ms) {
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("is-visible"), ms);
}

/** Transient toast for command output. Sits over the message pane, holds
 *  while the pointer is inside it, and scrolls when the content is tall. */
function toast(msg, kind = "info") {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    // ⚠️ `.toast` had pointer-events: none, so these could never fire. The
    // CSS now lets it take the pointer, which is what makes holding possible.
    el.addEventListener("mouseenter", () => {
      el._held = true;
      el.classList.add("is-held");
      clearTimeout(el._t);
    });
    el.addEventListener("mouseleave", () => {
      el._held = false;
      el.classList.remove("is-held");
      armToastDismiss(el, TOAST_AFTER_HOVER_MS);
    });
    document.body.appendChild(el);
  }
  el.textContent = msg;
  // Rebuilt, so the held state has to be carried over: a toast replaced while
  // the pointer is inside it would otherwise lose its outline and its hold.
  el.className = `toast is-${kind}${el._held ? " is-held" : ""}`;
  el.classList.add("is-visible");
  el.scrollTop = 0;
  if (!el._held) armToastDismiss(el, TOAST_MS);
}

// 🛑 ONE table. The suggestion popover and /help both read it, and the switch
// in tryDispatchSlashCommand is the only other place a command name appears.
// A hand-kept help string drifted from the dispatcher is the bug this avoids.
const CATEGORY_LABELS = {
  conversation: "CONVERSATION",
  messaging: "MESSAGING",
  status: "STATUS",
  admin: "ADMIN — destructive",
  system: "SYSTEM",
};

const COMMANDS = [
  {
    name: "dm",
    arg: "<peer>",
    desc: "open a DM",
    suggest: "peer",
    cat: "conversation",
  },
  {
    name: "join",
    arg: "<#room>",
    desc: "join a room (auto-creates)",
    suggest: "room",
    cat: "conversation",
  },
  {
    name: "leave",
    arg: "",
    desc: "leave the current room",
    cat: "conversation",
  },
  {
    name: "back",
    arg: "",
    desc: "return to no-target home",
    cat: "conversation",
  },

  {
    name: "dispatch",
    arg: "<peer> <text>",
    desc: "hand a task to a peer",
    suggest: "peer",
    cat: "messaging",
  },
  {
    name: "broadcast",
    arg: "<#room> <text>",
    desc: "hand a task to a room",
    suggest: "room",
    cat: "messaging",
  },
  {
    name: "alert",
    arg: "<target> <text>",
    desc: "urgent — surfaces in their alert lane",
    suggest: "any",
    cat: "messaging",
  },

  { name: "who", arg: "", desc: "list peers and their status", cat: "status" },
  { name: "rooms", arg: "", desc: "list rooms you belong to", cat: "status" },
  { name: "whoami", arg: "", desc: "show your own handle", cat: "status" },

  {
    name: "kick",
    arg: "<peer>",
    desc: "remove a peer from the bus",
    suggest: "peer",
    cat: "admin",
  },
  {
    name: "delete",
    arg: "<#room>",
    desc: "delete a room and its messages, for everyone",
    suggest: "room",
    cat: "admin",
  },
  {
    name: "clear",
    arg: "<target>",
    desc: "delete every message in a room or DM, for everyone in it",
    suggest: "any",
    cat: "admin",
  },

  { name: "help", arg: "", desc: "the commands, as a toast", cat: "system" },
  {
    name: "cheat-sheet",
    arg: "",
    desc: "the same commands plus every gesture, in the stream",
    cat: "system",
  },
  {
    name: "cli-commands",
    arg: "",
    desc: "the CLI, MCP and supervisor commands, each with a copy button",
    cat: "system",
  },
];

// Grouped, because a flat list reads as unrelated things. Same builder as the
// cheat sheet, so a new command's description cannot come out two ways.
// The toast outdents its headings; the sheet indents them to sit under its own.
const HELP_TEXT = commandBlock(COMMANDS, CATEGORY_LABELS, {
  headingIndent: "",
});

// ── Composer suggestions ────────────────────────────────────────────────

const CARET_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

function renderSuggest() {
  const s = state.suggest;
  el.suggest.innerHTML = "";
  el.suggest.hidden = !s;
  if (!s) return;
  let shownCat = null;
  s.items.forEach((item, i) => {
    // Only while listing COMMANDS. An argument list is one kind of thing.
    if (s.kind === "command" && item.cat && item.cat !== shownCat) {
      shownCat = item.cat;
      el.suggest.appendChild(
        h("div", { className: "composer-suggest__cat" }, [
          CATEGORY_LABELS[item.cat],
        ]),
      );
    }
    el.suggest.appendChild(
      h(
        "div",
        {
          className: `composer-suggest__row${i === s.index ? " is-active" : ""}`,
          role: "option",
          "aria-selected": i === s.index ? "true" : "false",
          // mousedown, not click: click fires after the textarea has already
          // lost focus, and blur closes the popover first.
          onmousedown: (e) => {
            e.preventDefault();
            acceptSuggestion(i);
          },
        },
        [
          h("span", { className: "composer-suggest__name" }, [item.name]),
          item.arg
            ? h("span", { className: "composer-suggest__arg" }, [item.arg])
            : null,
          h("span", { className: "composer-suggest__desc" }, [item.desc]),
        ],
      ),
    );
  });
  const hint = s.truncated
    ? `showing ${s.items.length} of ${s.truncated} · keep typing to narrow · Tab or Enter to accept · Esc to dismiss`
    : "Tab or Enter to accept · Esc to dismiss";
  el.suggest.appendChild(
    h("div", { className: "composer-suggest__hint" }, [hint]),
  );
}

function updateSuggest() {
  const value = el.composerInput.value;
  const caret = el.composerInput.selectionStart ?? value.length;
  const peers = state.peers
    .filter((p) => p.handle !== state.handle)
    .map((p) => p.handle);
  const rooms = [
    ...state.rooms.map((r) => r.name),
    ...state.discoverRooms.map((r) => r.name),
  ];
  // A slash line is a command line. Only when it is not does # mean a name.
  const sync =
    suggestionsFor(value, { commands: COMMANDS, peers, rooms }) ??
    mentionSuggestionsFor(value, caret, { peers, rooms });
  if (sync) {
    state.suggest = sync;
    renderSuggest();

    return;
  }
  // "@" needs the server, because the browser cannot read the disk.
  if (!atTokenAt(value, caret)) {
    state.suggest = null;
    renderSuggest();

    return;
  }
  // Deliberately NOT cleared first. Clearing here makes the popover blink
  // shut on every keystroke while the next listing is in flight.
  requestHints(value, caret);
}

// 🛑 A STALE REPLY MUST NOT LAND. Each keystroke starts a request, and they
// can finish out of order, so the newest sequence number wins and the value
// is re-checked. Without this, typing fast shows hints for a path you have
// already moved past, and Tab then splices THAT path in.
let hintSeq = 0;

async function requestHints(value, caret) {
  const seq = hintSeq + 1;
  hintSeq = seq;
  const token = atTokenAt(value, caret);
  let hints = [];
  let total = 0;
  try {
    const body = await api(`/api/files?q=${encodeURIComponent(token.query)}`);
    hints = body.hints ?? [];
    total = body.total ?? hints.length;
  } catch (e) {
    console.error("file hints failed", e);
  }
  if (seq !== hintSeq) return;
  if (el.composerInput.value !== value) return;
  state.suggest = pathSuggestionsFor(hints, value, caret);
  // 🛑 A SILENT CAP READS AS A MISSING FILE. 30 of 30 and 30 of 34 looked
  // identical, so a file that was there looked absent.
  if (state.suggest) state.suggest.truncated = total > hints.length ? total : 0;
  renderSuggest();
}

function closeSuggest() {
  if (!state.suggest) return;
  state.suggest = null;
  renderSuggest();
}

function moveSuggest(delta) {
  const s = state.suggest;
  s.index = moveIndex(s.index, delta, s.items.length);
  renderSuggest();
}

function applyHistory({ index, draft, value }) {
  state.history.index = index;
  state.history.draft = draft;
  el.composerInput.value = value;
  el.composerInput.setSelectionRange(value.length, value.length);
  el.composerInput.style.height = "auto";
  el.composerInput.style.height = el.composerInput.scrollHeight + "px";
  closeSuggest();
}

/** Typing, sending or dismissing all mean you are no longer browsing. */
function leaveHistory() {
  state.history.index = null;
  state.history.draft = null;
}

function acceptSuggestion(i) {
  const s = state.suggest;
  if (!s) return;
  const item = s.items[i ?? s.index];
  el.composerInput.value = item.insert;
  closeSuggest();
  el.composerInput.focus();
  // A mention completes mid-sentence, so the caret belongs where the name
  // ended, not at the end of the line.
  if (item.caret != null)
    el.composerInput.setSelectionRange(item.caret, item.caret);
  // A path item says so for itself: a directory reopens to offer its
  // contents, and it inserts no trailing space for acceptReopens to find.
  // Otherwise, only a command that TAKES an argument reopens. "/help"
  // reopening on itself is what left Enter unable to send.
  if (item.reopen ?? acceptReopens(item.insert)) updateSuggest();
}

/** Returns true if the input was consumed as a command (do not send).
 *  Returns false to fall through to normal message send. */
async function tryDispatchSlashCommand(input) {
  if (!input.startsWith("/")) return false;
  const parts = input.slice(1).trim().split(/\s+/);
  const cmd = parts[0];
  const args = parts.slice(1);
  switch (cmd) {
    case "dm": {
      const peer = args[0];
      if (!peer) {
        toast("usage: /dm <peer>", "warn");
        return true;
      }
      if (!state.peers.find((p) => p.handle === peer)) {
        toast(`unknown peer: ${peer}`, "warn");
        return true;
      }
      await selectTarget(peer);
      return true;
    }
    case "join": {
      const room = args[0];
      if (!room || !room.startsWith("#")) {
        toast("usage: /join #room", "warn");
        return true;
      }
      try {
        await joinRoom(room);
        await fetchWhoami();
        await selectTarget(room);
      } catch (e) {
        toast(`join failed: ${e.message}`, "error");
      }
      return true;
    }
    case "leave": {
      if (!state.currentTarget || !state.currentTarget.startsWith("#")) {
        toast("not in a room", "warn");
        return true;
      }
      try {
        await api("/api/rooms/leave", {
          method: "POST",
          body: JSON.stringify({ room: state.currentTarget }),
        });
        state.currentTarget = null;
        await fetchWhoami();
        renderSidebar();
        renderPaneHeader();
        renderMessages();
      } catch (e) {
        toast(`leave failed: ${e.message}`, "error");
      }
      return true;
    }
    case "back": {
      state.currentTarget = null;
      renderSidebar();
      renderPaneHeader();
      renderMessages();
      return true;
    }
    case "who": {
      toast(
        state.peers
          .map((p) => `${p.online ? "●" : "·"} ${p.handle}`)
          .join("\n") || "(no peers)",
        "info",
      );
      return true;
    }
    case "rooms": {
      const j = state.rooms.map((r) => `▸ ${r.name}`).join("\n");
      const d = state.discoverRooms.map((r) => `+ ${r.name}`).join("\n");
      toast(
        [j || "(no joined rooms)", d && "— discover —", d]
          .filter(Boolean)
          .join("\n"),
        "info",
      );
      return true;
    }
    case "whoami": {
      toast(`${state.handle} · v${state.version}`, "info");
      return true;
    }
    case "help": {
      toast(HELP_TEXT, "info");
      return true;
    }
    case "cheat-sheet": {
      showEphemeral("/cheat-sheet", cheatSheet(COMMANDS, CATEGORY_LABELS));
      return true;
    }
    // 🛑 NOT `COMMANDS`. The slash commands have two homes already, `/help`
    // and `/cheat-sheet`, and this surface is the only one that can carry a
    // copy button — which is what makes it the right home for commands you
    // paste into a terminal. Ruled by lee.
    case "cli-commands": {
      showEphemeral("/cli-commands", null, {
        sections: commandRows(INVENTORY, INVENTORY_LABELS, INVENTORY_PREFIXES),
      });
      return true;
    }
    // Same wire as a normal send, only the kind differs. The recipient's
    // client is what makes a dispatch a hand-off and an alert loud.
    case "dispatch":
    case "broadcast":
    case "alert": {
      const target = args[0];
      const text = args.slice(1).join(" ");
      if (!target || !text) {
        toast(`usage: /${cmd} <target> <text>`, "warn");
        return true;
      }
      if (cmd === "broadcast" && !target.startsWith("#")) {
        toast("/broadcast takes a #room", "warn");
        return true;
      }
      if (cmd === "dispatch" && target.startsWith("#")) {
        toast("/dispatch takes a peer — use /broadcast for a room", "warn");
        return true;
      }
      try {
        await sendMessage(target, text, cmd === "alert" ? "alert" : "dispatch");
        toast(`sent to ${target}`, "info");
        await refresh();
      } catch (e) {
        toast(`${cmd} failed: ${e.message}`, "error");
      }
      return true;
    }
    case "kick": {
      const peer = args[0];
      if (!peer) {
        toast("usage: /kick <peer>", "warn");
        return true;
      }
      await kickPeer(peer);
      return true;
    }
    case "delete": {
      const room = args[0];
      if (!room || !room.startsWith("#")) {
        toast("usage: /delete #room", "warn");
        return true;
      }
      await deleteRoomEntry(room);
      return true;
    }
    case "clear": {
      // Named explicitly, like /delete, and NOT taken from the open pane. One
      // click reaches this in the web UI, so the target is never implied.
      const target = args[0];
      if (!target) {
        toast("usage: /clear <#room|peer>", "warn");
        return true;
      }
      await clearConversation(target);
      return true;
    }
    default:
      toast(`unknown command: /${cmd}   (try /help)`, "warn");
      return true;
  }
}

// ── Composer ─────────────────────────────────────────────────────────────

// #102 — filter and highlight the open conversation as the term is typed.
el.paneSearch.addEventListener("input", () => {
  state.searchTerm = el.paneSearch.value;
  // 🛑 A NEW TERM INVALIDATES THE WALK. "3 of 12" against a different term is
  // a position in a list that no longer exists, and the next Enter would jump
  // somewhere the reader never chose.
  state.matchIndex = -1;
  // #447 — the local filter is the instant path and the server call trails it.
  scheduleRemoteSearch();
  // 🛑 NOT forceBottom. Filtering while scrolled up must not yank the reader
  // to the newest hit; the jump affordance already offers that.
  renderMessages();
});

// Escape clears the filter rather than closing anything, because an empty box
// and a hidden message list look the same and only one of them is a mistake.
el.paneSearch.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  e.preventDefault();
  el.paneSearch.value = "";
  state.searchTerm = "";
  state.matchIndex = -1;
  scheduleRemoteSearch();
  renderMessages();
});

/**
 * Enter walks the filter's matches, Shift-Enter walks back.
 *
 * 🛑 FOCUS STAYS IN THE INPUT. Moving DOM focus to the row would take it off
 * the box, and the reader's NEXT Enter would go nowhere — the same trap as a
 * find-in-page field. The mark is the position indicator instead.
 *
 * ⚠️ WALKS `state.renderedIds`, which is what the filter actually produced,
 * not a recount of the term. A second matcher here could disagree with the one
 * that built the list, and then the count and the rows would differ.
 */
el.paneSearch.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();

  const ids = state.renderedIds;

  if (state.searchTerm.trim() === "" || ids.length === 0) return;

  state.matchIndex = nextMatchIndex(
    state.matchIndex,
    ids.length,
    e.shiftKey ? -1 : 1,
  );
  const id = ids[state.matchIndex];

  if (id !== undefined) revealMessage(id);
  el.paneSearch.title = matchPositionLabel(state.matchIndex, ids.length);
});

el.composerInput.addEventListener("input", () => {
  // Auto-grow up to CSS max-height.
  el.composerInput.style.height = "auto";
  el.composerInput.style.height = el.composerInput.scrollHeight + "px";
  // applyHistory sets .value directly, which fires no input event, so this
  // only runs for a real keystroke.
  leaveHistory();
  updateSuggest();
});

el.composerInput.addEventListener("blur", closeSuggest);

el.composerInput.addEventListener("keydown", (ev) => {
  // 🛑 Ahead of the Enter-sends rule below, or accepting a suggestion would
  // send the half-typed command instead.
  if (state.suggest) {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      return moveSuggest(1);
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      return moveSuggest(-1);
    }
    // The popover owns the arrows while it is open, same as the CLI.
    if (ev.key === "Escape") {
      ev.preventDefault();
      leaveHistory();
      return closeSuggest();
    }
    // 🛑 These move the caret WITHOUT firing input, so the open list would
    // still describe the token the caret just left, and Tab would splice the
    // name at the old offsets.
    if (CARET_KEYS.has(ev.key)) return closeSuggest();
    if (ev.key === "Tab" || (ev.key === "Enter" && !ev.shiftKey)) {
      // 🛑 Nothing left to complete: the input ALREADY equals what accepting
      // would insert. Enter has to send, or a finished command is stuck until
      // you type a space. "/who" still reaches "/whoami" with ArrowDown,
      // because that item's insert differs from the input.
      const done = enterShouldSend(state.suggest, el.composerInput.value);
      if (!done) {
        ev.preventDefault();
        return acceptSuggestion();
      }
      closeSuggest();
      if (ev.key === "Tab") {
        ev.preventDefault();
        return;
      }
      // Enter falls through to the send rule below.
    }
  } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
    const delta = ev.key === "ArrowUp" ? -1 : 1;
    const caret = el.composerInput.selectionStart ?? 0;
    if (historyKeyApplies(el.composerInput.value, caret, delta)) {
      const step = historyStep(state.history, delta, el.composerInput.value);
      // Nothing to recall, so leave the key to the browser.
      if (step) {
        ev.preventDefault();
        return applyHistory(step);
      }
    }
  }
  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    el.composer.requestSubmit();
  }
});

el.composer.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  closeSuggest();
  const body = el.composerInput.value.trim();
  if (!body) return;
  state.history.entries = pushHistory(state.history.entries, body);
  leaveHistory();
  el.composerSend.disabled = true;
  try {
    // Slash commands dispatch client-side without hitting sendMessage.
    // They work regardless of whether a target is selected — /dm and /join
    // in particular are how you get INTO a target.
    if (await tryDispatchSlashCommand(body)) {
      el.composerInput.value = "";
      el.composerInput.style.height = "auto";
      return;
    }
    if (!state.currentTarget) {
      toast("select a peer or room first (/dm <peer> or /join #room)", "warn");
      return;
    }
    await sendMessage(state.currentTarget, body);
    el.composerInput.value = "";
    el.composerInput.style.height = "auto";
    await refresh();
  } catch (e) {
    console.error("send failed", e);
    toast(`send failed: ${e.message}`, "error");
  } finally {
    el.composerSend.disabled = false;
    el.composerInput.focus();
  }
});

// ── SSE ──────────────────────────────────────────────────────────────────

/**
 * #240 — one re-armable timer per working handle. NOT an interval: lee ruled
 * out polling on this whole path, and a tick is what re-arms this.
 */
const pulseTimers = new Map();

function stopPulseFailsafe(handle) {
  clearTimeout(pulseTimers.get(handle));
  pulseTimers.delete(handle);
}

/**
 * ⚠️ THE FAILSAFE IS NOT THE NORMAL PATH. `onTurnEnd`, `onExit` and
 * `replaceChild` each POST an `end`. This only has to outlast a child that
 * died without reaching any of them, so a dead agent's dot cannot pulse
 * forever.
 */
function armPulseFailsafe(handle) {
  stopPulseFailsafe(handle);
  pulseTimers.set(
    handle,
    setTimeout(() => {
      pulseTimers.delete(handle);
      state.activity = nextPulses(state.activity, { handle, phase: "end" });
      paintPulse(handle);
    }, PULSE_FAILSAFE_MS),
  );
}

/**
 * Repaint EVERY row for a handle from `state.activity`, without a render.
 *
 * 🛑 THIS MUST NOT CALL renderSidebar(). Since #399 it would rebuild the peers
 * section, and `openMenuFor` is state-backed so a menu would be rebuilt open
 * rather than closed — but four section rebuilds a second is still the wrong
 * shape for a class toggle.
 *
 * 🛑 A SUPERVISED AGENT HAS TWO ROWS UNDER ONE HANDLE (#482). One is in the
 * agents section and one is in peers, and both carry `data-kind="peer"`. The
 * agents section sorts first, so dressing only the first match left the peers
 * row showing whatever it was last rendered with.
 *
 * A handle with no row is normal and silent — a pulse can arrive for an agent
 * the peer list has not caught up with, or one the operator cannot see.
 */
function paintPulse(handle) {
  // 🛑 BOTH RESOLVED ONCE, ABOVE THE LOOP. Each depends on the handle and not
  // on the row, so reading them per row would invite a guard that exits the
  // whole function from inside the iteration and abandons the rows after it.
  //
  // `kind` is true by construction: the selector below keys on it.
  const working = state.activity.has(handle);
  const title = dotTitle({ kind: "peer", working });

  const rows = el.sidebar.querySelectorAll(
    `.sidebar__item[data-kind="peer"][data-handle="${CSS.escape(handle)}"]`,
  );

  for (const row of rows) {
    row.classList.toggle("is-working", working);

    const dot = row.querySelector(".sidebar__item-dot");
    if (dot === null) continue;

    // 🛑 AN `end` MUST UNDO WHAT A TICK DID. Skipping a null title would leave
    // "Working" on the dot of an agent that stopped minutes ago, and only a
    // full rebuild would clear it.
    if (title === null) {
      for (const attr of ["title", "aria-label", "role"])
        dot.removeAttribute(attr);
      continue;
    }

    dot.setAttribute("title", title);
    dot.setAttribute("aria-label", title);
    dot.setAttribute("role", "img");
  }
}

function connectSse() {
  const source = new EventSource("/api/events");
  source.addEventListener("wake", () => {
    refresh();
  });

  // #240 — the supervisor POSTs /api/activity and server.ts fans this out.
  // 🛑 THE FRAME IS THE MESSAGE. Unlike `wake`, there is nothing to re-fetch:
  // no endpoint reports who is working.
  source.addEventListener("activity", (e) => {
    const event = activityEvent(e.data);
    if (event === null) return;

    const next = nextPulses(state.activity, event);
    // All but the first tick of a turn say nothing new, and the reducer signals
    // that by handing back the same Set.
    const changed = next !== state.activity;
    state.activity = next;

    if (event.phase === "tick") armPulseFailsafe(event.handle);
    else stopPulseFailsafe(event.handle);

    if (changed) paintPulse(event.handle);
  });

  // 🛑 A SEPARATE EVENT, SERVER-POLLED, NOT FILE-WATCHED. A dropped `wake`
  // costs a chat message some latency; a dropped approval means a blocked
  // agent the operator never sees.
  source.addEventListener("approvals", async () => {
    await fetchApprovals();
    renderApprovals();
  });
  source.addEventListener("error", () => {
    // EventSource auto-reconnects. Just log for debugging.
    // console.warn('SSE dropped, browser will retry');
  });
}

// ── Boot ─────────────────────────────────────────────────────────────────

// ── dropping a file onto the window ─────────────────────────────────────

/**
 * 🛑 THE PATH IS IN text/uri-list, NOT IN dataTransfer.files.
 *
 * A dropped `File` exposes `.name` and no path — a browser privacy boundary,
 * not an oversight. Finder and VS Code also put `file:///...` URLs on the
 * drag, and that is the only place a full path appears.
 *
 * 🛑 dragover MUST preventDefault or no drop event fires at all. That is the
 * commonest reason a drop handler looks dead.
 */
function wireFileDrop() {
  let depth = 0;

  // dragenter/dragleave fire for every child element the pointer crosses, so
  // a plain toggle flickers. Counting is what makes the highlight stable.
  window.addEventListener("dragenter", (e) => {
    if (!carriesFiles(e)) return;
    depth += 1;
    el.app.classList.add("is-dropping");
  });

  window.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) el.app.classList.remove("is-dropping");
  });

  window.addEventListener("dragover", (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  window.addEventListener("drop", (e) => {
    depth = 0;
    el.app.classList.remove("is-dropping");
    if (!carriesFiles(e)) return;
    // Without this the browser NAVIGATES to the dropped file and the page is
    // gone, unsent message and all.
    e.preventDefault();
    // 🛑 EVERYTHING IS READ OFF `dataTransfer` HERE, SYNCHRONOUSLY, AND THIS
    // LISTENER IS NOT `async` ON PURPOSE. A browser may neuter the
    // `DataTransfer` once the event turn ends, so an upload that awaited first
    // and read `.files` after would find it empty.
    const uriList =
      e.dataTransfer.getData("text/uri-list") ||
      e.dataTransfer.getData("text/plain");
    const files = Array.from(e.dataTransfer.files ?? []);
    void handleDrop(uriList, files);
  });
}

/** A drag from a browser carries text and no files; it has no path to give. */
function carriesFiles(e) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

/**
 * 🛑 TWO DRAG SHAPES, AND ONLY ONE OF THEM NEEDS AN UPLOAD.
 *
 * Finder and VS Code put `file:///...` on `text/uri-list`, which is a real
 * local path and goes straight into the composer. A plain browser file drop
 * carries no path at all — only `File.name` — so its BYTES are uploaded and
 * the composer shows where the server saved them (#507).
 */
async function handleDrop(uriList, files) {
  const paths = pathsFromUriList(uriList);

  if (paths.length > 0) {
    insertPathsAtCaret(paths);

    return;
  }

  if (files.length === 0) {
    toast("nothing droppable in that drop", "warn");

    return;
  }

  await uploadDroppedFiles(files);
}

function insertPathsAtCaret(paths) {
  insertAtCaret(
    `${dropInsertText(paths, state.roots ?? { cwd: "", home: "" })} `,
  );
}

/**
 * Upload each dropped file and insert the paths they were saved at.
 *
 * 🛑 THE CAP IS CHECKED BEFORE SENDING, and the server checks it again. A
 * browser that uploads megabytes before being refused reads the refusal as a
 * transport error, which is what `tooLarge` in `server.ts` records.
 *
 * 🛑 AND THE IN-FLIGHT CLASS COMES OFF IN A `finally`. An upload that throws
 * would otherwise leave the page looking busy for the rest of the session.
 */
async function uploadDroppedFiles(files) {
  const sendable = [];
  for (const file of files) {
    const why = uploadRefusal(file, state.uploadMaxBytes);
    if (why) toast(why, "warn");
    else sendable.push(file);
  }
  if (sendable.length === 0) return;

  el.app.classList.add("is-uploading");
  try {
    const saved = [];
    for (const file of sendable) {
      const path = await uploadOne(file);
      if (path !== null) saved.push(path);
    }
    if (saved.length > 0) insertPathsAtCaret(saved);
  } finally {
    el.app.classList.remove("is-uploading");
  }
}

/** The saved path, or null once the failure has been reported. */
async function uploadOne(file) {
  try {
    const res = await fetch(
      `/api/uploads?name=${encodeURIComponent(file.name)}`,
      { method: "POST", body: file },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // The server's own words when it gave any, because "could not upload"
      // alone does not say whether to retry or to pick a smaller file.
      toast(
        body.error
          ? `could not upload ${file.name} — ${body.error}`
          : `could not upload ${file.name}`,
        "warn",
      );

      return null;
    }

    return body.path ?? null;
  } catch (e) {
    toast(`could not upload ${file.name} — ${e.message}`, "warn");

    return null;
  }
}

/**
 * Inserts at the caret rather than replacing, because a drop lands in the
 * middle of a half-written message and replacing would eat it.
 */
function insertAtCaret(text) {
  const input = el.composerInput;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.value = input.value.slice(0, start) + text + input.value.slice(end);
  input.focus();
  const caret = start + text.length;
  input.setSelectionRange(caret, caret);
  // The composer's own input handler drives the completion list, and setting
  // .value does not fire it.
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function boot() {
  initTheme();
  try {
    await fetchWhoami();
  } catch (e) {
    el.loading.textContent = `Failed to reach server: ${e.message}`;
    return;
  }
  el.loading.hidden = true;
  el.app.hidden = false;

  // 🛑 BOOT DOES NOT CALL refresh(), SO EVERY NEW VIEW MUST BE LISTED HERE
  // TOO. The approvals card was added to refresh() only, which meant a
  // blocked agent was invisible until some unrelated wake event arrived. No
  // unit test could see it; opening the page did.
  await fetchApprovals();
  // 🛑 BOTH OF THESE WERE IN refresh() ONLY, which is the trap the comment
  // above names. MEASURED: a freshly opened page said "(no supervised agents
  // running)" with two supervisors live, and "(nothing claimed)" over held
  // claims, until an unrelated wake event arrived. Those panels SAY they are
  // empty, so the lie reads as a fact. A test now asserts boot() fills
  // everything refresh() does.
  await fetchClaims();
  await fetchLiveAgents();
  await fetchRegistrations();

  renderSidebar();
  renderPaneHeader();
  renderApprovals();
  renderMessages({ forceBottom: true });
  wireFileDrop();
  connectSse();

  // 🛑 AFTER THE FIRST RENDER, NOT BEFORE. A pasted link has to find a built
  // sidebar and a resolved handle, and the docblock above is explicit that
  // boot does not call refresh() — so a new view listed only there is
  // invisible on a cold open, which is exactly what a link IS.
  await openHashTarget();
}

// Scrolling back down by hand is the same intent as pressing the jump.
el.messages.addEventListener("scroll", () => {
  if (state.unreadBelow !== 0 && isPinnedToBottom(streamGeometry()))
    state.unreadBelow = 0;
  // Every scroll, not just the ones that clear unread: the badge also has to
  // appear when you scroll up with nothing new waiting.
  renderJumpNewest();
});

el.jumpNewest.addEventListener("click", jumpToNewest);

// #104 — the fragment is the route. `hashchange` covers clicking an id link in
// the open conversation; the load call covers a pasted link and a reload.
window.addEventListener("hashchange", () => {
  void openHashTarget();
});

// #92 — the custom-style editor.
function openStyleEditor(room, markdown) {
  if (!el.styleEditor) return;
  el.styleEditorRoom.textContent = room;
  el.styleEditorText.value = markdown;
  el.styleEditorError.textContent = "";
  el.styleEditor.hidden = false;
  el.styleEditorText.focus();
}

function closeStyleEditor() {
  if (el.styleEditor) el.styleEditor.hidden = true;
}

if (el.paneStyleEdit) {
  el.paneStyleEdit.addEventListener("click", () => {
    const room = state.rooms.find((r) => r.name === state.currentTarget);
    if (room) openStyleEditor(room.name, room.style_custom ?? "");
  });
}

if (el.styleEditorCancel) {
  el.styleEditorCancel.addEventListener("click", () => {
    closeStyleEditor();
    // Put the selector back to what the room actually holds, so cancelling
    // does not leave it reading "custom" over an unsaved style.
    const current = state.rooms.find((r) => r.name === state.currentTarget);
    if (el.paneStyle) el.paneStyle.value = current?.style ?? "";
  });
}

if (el.styleEditorSave) {
  el.styleEditorSave.addEventListener("click", async () => {
    const room = state.currentTarget;
    const check = customStyleSubmission(el.styleEditorText.value);

    if (!check.ok) {
      el.styleEditorError.textContent = check.error;
      return;
    }

    try {
      await api("/api/rooms/style", {
        method: "POST",
        body: JSON.stringify({
          room,
          style: check.style,
          custom: check.custom,
        }),
      });
      closeStyleEditor();
      await refresh();
    } catch (e) {
      el.styleEditorError.textContent = String(e.message ?? e);
    }
  });
}

// #92 — saving a room's conversation style. `custom` opens the editor instead
// of saving, because the server demands markdown alongside it.
if (el.paneStyle) {
  el.paneStyle.addEventListener("change", async () => {
    const room = state.currentTarget;
    const chosen = el.paneStyle.value;

    if (!room || !room.startsWith("#")) return;

    const current = state.rooms.find((r) => r.name === room);
    const decision = styleSelection(chosen, current?.style ?? null);

    if (decision.action === "edit") {
      openStyleEditor(room, current?.style_custom ?? "");
      return;
    }

    closeStyleEditor();

    try {
      await api("/api/rooms/style", {
        method: "POST",
        body: JSON.stringify({ room, style: decision.style }),
      });
      await refresh();
    } catch (e) {
      console.error("could not save the style", e);
      el.paneStyle.value = current?.style ?? "";
    }
  });
}

// Anywhere else closes an open (...) menu. The button and the menu both
// stopPropagation, so this only ever fires for a click outside them.
document.addEventListener("click", closeItemMenu);
// 🛑 ONE LADDER, ONE HANDLER. Escape means "back out of the innermost thing",
// and focusing the composer is the outermost case of that. Split across two
// handlers it would close a menu AND move focus on the same keystroke.
//
// The composer's own keydown handles the popover case and stops there, so by
// the time this runs the popover is already dealt with.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.suggest) return; // the composer handler owns this one
  if (state.openMenuFor !== null) {
    closeItemMenu();
    return;
  }
  // ⚠️ Deliberately does NOT clear the input. Escape must never discard a
  // draft, and focusing a field that is already focused is a harmless no-op.
  el.composerInput.focus();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "End" || e.ctrlKey || e.metaKey || e.altKey) return;
  // End is a caret key in the composer. Only claim it when there is no text
  // for the caret to move through.
  if (
    document.activeElement === el.composerInput &&
    el.composerInput.value !== ""
  )
    return;
  e.preventDefault();
  jumpToNewest();
});

// ⚠️ `navigator.platform` is deprecated and is still the only field every
// browser reports. `userAgentData` is Chromium-only, so it is the preference
// rather than the source of truth. iPadOS reports "MacIntel" and takes Cmd too,
// so landing there is correct.
const IS_MAC = /mac|iphone|ipad/i.test(
  navigator.userAgentData?.platform || navigator.platform || "",
);

// The box names the key that reaches it. The HTML ships a bare "Search" as the
// no-JS fallback, because the combo differs per platform and the markup does not.
el.paneSearch.placeholder = searchPlaceholder(IS_MAC);
// 🛑 AND THE ACCESSIBLE NAME, which is the only one a screen reader reads.
// `aria-label` wins over `placeholder`, so the placeholder alone leaves an
// assistive-tech user never told the key exists. Found by claude1 on PR 124.
//
// ⚠️ `setAttribute`, NOT the `ariaLabel` IDL property. Where that reflection is
// unsupported the assignment quietly creates a plain JS property and sets no
// attribute, and a test that greps source cannot see the difference. Every
// other aria in this file is set by attribute name too.
el.paneSearch.setAttribute("aria-label", searchAriaLabel(IS_MAC));

// Cmd-F on macOS, Ctrl-F everywhere else, focuses the conversation filter.
//
// 🛑 THIS OUTRANKS THE BROWSER'S FIND-IN-PAGE ON PURPOSE. Find-in-page can only
// see the rows already in the DOM and cannot hide the rest, so on a long
// conversation it is strictly worse than the box it replaces.
//
// `select()` rather than a bare focus: a second press should replace the term,
// which is how every find field behaves. Escape already clears the box.
document.addEventListener("keydown", (e) => {
  if (!focusSearchKeyApplies(e, IS_MAC)) return;
  e.preventDefault();
  el.paneSearch.focus();
  el.paneSearch.select();
});

boot();
