import "./styles.css";
import { CodeEditor, type EditorSelection } from "./editor";
import { Speaker } from "./tts";
import { Listener } from "./stt";
import { Player } from "./player";
import { icon } from "./icons";
import { AgentSetup } from "./agentSetup";
import { SessionsHome } from "./sessionsHome";
import { audibleNow, firstScreen, tabTitle } from "./sessionsView";
import { LIST_STATUS_LABELS, listStatus, sessionIdFromPath, type SessionSummary } from "../shared/sessions";
import { baseSpeed, commandChipText, fileTabs, isNarrow, playerKey, playerStatus, readPane, resumedTabs, togglePane, type PaneId } from "./view";
import { clampRate, filterEnglishVoices, pickDefaultVoice } from "./voices";
import { chipLabel, type SelectionChip } from "../shared/context";
import { formatClock, type TimelineMarker } from "../shared/timeline";
import { lfOffset, rawSlice, toLf } from "../shared/eol";
import type { AgentStatus, ClientMessage, ModelInfo, ServerMessage, TranscriptEntry } from "../shared/protocol";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const PANE_KEY = "pairpilot.pane";
const PANE_TITLES: Record<PaneId, string> = { chat: "Chat", tools: "Tools", settings: "Settings" };
const PANE_ICONS = { chat: "chat-bubble-left-right", tools: "command-line", settings: "cog-6-tooth" } as const;
/** How long after the last selection change it becomes a chip (a drag settles). */
const SELECTION_SETTLE_MS = 300;

// ---------- state ----------
const state = {
  status: "idle" as AgentStatus,
  muted: false,
  sessionActive: false,
  workspace: "",
  /** Workspace files on disk (the ⋯ menu). */
  files: [] as string[],
  work: { editing: null as string | null, unfinished: [] as string[] },
  follow: true,
  /** Tabs I opened. */
  opened: [] as string[],
  /** A file I'm looking at instead of the driver's; null: the driver's. */
  viewPath: null as string | null,
  lastAgentPath: null as string | null,
  /** Files as they are on disk now, for tabs with no history. */
  disk: new Map<string, string>(),
  defaultModel: "",
  models: [] as ModelInfo[],
  speed: 18,
  chips: [] as SelectionChip[],
  pendingSel: null as SelectionChip | null,
  pendingSelTimer: 0,
  pane: readPane(localStorage.getItem(PANE_KEY)),
  via: "text" as "voice" | "text",
  /** This page's session (/s/<id>); undefined on the sessions home / start screen. */
  sessionId: sessionIdFromPath(location.pathname),
  title: undefined as string | undefined,
  /** The session's backend is live (false: a stored session, until it resumes). */
  live: true,
  sessions: [] as SessionSummary[],
  /** The navigator asked for the start screen (New session): the home doesn't take over. */
  wantStart: false,
  audible: true,
};

// ---------- socket ----------
let socket: WebSocket | undefined;
const outbox: ClientMessage[] = [];

function send(msg: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  else outbox.push(msg);
}

function connect(): void {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const query = state.sessionId ? `?session=${encodeURIComponent(state.sessionId)}` : "";
  const ws = new WebSocket(`${proto}://${location.host}/ws${query}`);
  socket = ws;
  ws.onopen = () => {
    send({ type: "settings", muted: state.muted || !speaker.supported });
    send({ type: "audible", audible: state.audible });
    while (outbox.length) ws.send(JSON.stringify(outbox.shift()));
    // A pause (e.g. text in the ask box) outlives a reconnect; the server forgot it with the old socket.
    player.resync();
  };
  ws.onmessage = (ev) => handle(JSON.parse(String(ev.data)) as ServerMessage);
  ws.onclose = () => {
    // The server released this client's hold with the socket: back to live.
    outbox.length = 0;
    player.goLive();
    setBanner("Disconnected from the PairPilot server — retrying…", true);
    setTimeout(connect, 1000);
  };
}

// ---------- components ----------
const editor = new CodeEditor($("editor"));
const askInput = $<HTMLInputElement>("ask-input");
const transcriptEl = $("transcript");
const terminalEl = $("terminal");

const speaker = new Speaker({
  onStart: (id) => send({ type: "speech_started", id }),
  onDone: (id) => send({ type: "speech_done", id }),
  onSpeakingChange: () => scheduleRender(),
});

const realClock = {
  now: () => performance.now(),
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const t = window.setTimeout(done, ms);
      function done() {
        window.clearTimeout(t);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
    }),
};

const player = new Player({
  clock: realClock,
  hold: (hold, rewind) => send(rewind === undefined ? { type: "hold", hold } : { type: "hold", hold, rewind }),
  utter: (text, message, label) => {
    // My words cut the driver's voice at once; the server interrupts its step.
    speaker.cancel();
    send({ type: "utterance", text, via: state.via, message, label });
  },
  liveVoice: { park: () => speaker.park(), unpark: () => speaker.unpark() },
  replay: { speak: (t) => !state.muted && speaker.replay(t), cancel: () => speaker.cancelReplay() },
  onChange: () => scheduleRender(),
});

// The Agent step: on the start screen (open on first run) and in Settings.
const settingsAgent = new AgentSetup($("settings-agent"), {
  id: "agent-settings",
  openOnFirstRun: false,
  onSaved: () => {
    void startAgent.load();
    if (state.sessionActive) setBanner("The new driver applies to the next session (⋯ → New session).", true);
  },
});
const startAgent = new AgentSetup($("start-agent"), {
  id: "agent-start",
  openOnFirstRun: true,
  onSaved: () => void settingsAgent.load(),
  // Until a choice is saved the model list is the previous backend's (the Agent step has its own model field); the demo has none.
  onState: (s) => ($("start-model-field").hidden = s.firstRun || s.current.agent === "fake"),
});

// The sessions home: the first screen when sessions exist.
const home = new SessionsHome($("home"), {
  onNew: () => showStart(),
  onOpen: (id) => location.assign(`/s/${encodeURIComponent(id)}`),
  onError: (m) => setBanner(m, true),
});

function showStart(): void {
  state.wantStart = true;
  home.show(false);
  void startAgent.load();
  $("start-screen").hidden = false;
  $<HTMLButtonElement>("start-btn").disabled = false;
  const back = $("start-back");
  back.hidden = state.sessions.length === 0 && !state.sessionActive;
  back.innerHTML = icon("arrow-uturn-left", 13);
  back.append(state.sessionActive ? "Back to this session" : "All sessions");
  $<HTMLTextAreaElement>("task").focus();
}

/** Lobby (no session on this page): the home when there are sessions, else the start screen. */
function showLobby(): void {
  if (state.sessionActive || state.wantStart) return;
  const screen = firstScreen(state.sessions, undefined);
  home.show(screen === "home");
  $("start-screen").hidden = screen === "home";
  const back = $("start-back");
  back.hidden = state.sessions.length === 0;
  back.innerHTML = icon("arrow-uturn-left", 13);
  back.append("All sessions");
}

function updateTitle(): void {
  const own = state.sessions.find((x) => x.id === state.sessionId);
  if (own) state.title = own.title;
  document.title = state.sessionActive ? tabTitle(state.title, listStatus(state.status, state.live)) : "PairPilot";
}

/** Only the tab you're looking at speaks; the others show subtitles. */
function updateAudible(): void {
  const now = audibleNow({ visibility: document.visibilityState, focused: document.hasFocus() });
  if (now === state.audible) return;
  state.audible = now;
  if (!now) speaker.cancel().forEach((id) => send({ type: "speech_done", id }));
  send({ type: "audible", audible: now });
}

function onStartScreen(): boolean {
  return !$("start-screen").hidden || home.visible;
}

/** Dictation goes into the ask box (so it pauses like typing); a final result sends like Enter. */
let dictation: { base: string } | null = null;
const join = (a: string, b: string) => (a && b ? `${a} ${b}` : a || b);
const listener = new Listener({
  onInterim: (text) => {
    if (onStartScreen()) {
      $("task-interim").textContent = text;
      return;
    }
    if (!text) return;
    dictation ??= { base: askInput.value.trim() };
    askInput.value = join(dictation.base, text);
    player.askInput(askInput.value);
    $("mic-btn").style.setProperty("--level", String(1 + Math.min(0.35, text.length / 400)));
  },
  onFinal: (text) => {
    if (onStartScreen()) {
      const task = $<HTMLTextAreaElement>("task");
      task.value = join(task.value, text);
      $("task-interim").textContent = "";
      return;
    }
    askInput.value = join(dictation?.base ?? askInput.value.trim(), text);
    dictation = null;
    submitAsk("voice");
  },
  onListening: (on) => {
    $("mic-btn").classList.toggle("listening", on);
    $("task-mic").classList.toggle("listening", on);
  },
  echoReference: () => (listener.isHandsFree ? speaker.echoReference() : ""),
  onError: (m) => setBanner(m, true),
});

// ---------- what the editor shows ----------
interface Shown {
  path: string | null;
  /** The file's text as it is (newlines untouched). */
  raw: string;
  caret: number | null;
  highlight: { from: number; to: number } | null;
  /** This is the version at the playhead (false: only today's version is known). */
  historical: boolean;
  absent: boolean;
  note: string | null;
}

function shown(): Shown {
  const v = player.view();
  const agentPath = v.doc?.path ?? null;
  if (state.viewPath === null || state.viewPath === agentPath) {
    return { path: agentPath, raw: v.doc?.content ?? "", caret: v.doc?.caret ?? null, highlight: v.doc?.highlight ?? null, historical: true, absent: false, note: null };
  }
  const path = state.viewPath;
  const version = player.versionAtPlayhead(path);
  if (version.state === "known") return { path, raw: version.content, caret: null, highlight: null, historical: true, absent: false, note: null };
  if (version.state === "absent") return { path, raw: "", caret: null, highlight: null, historical: true, absent: true, note: `${path} did not exist at this moment.` };
  return { path, raw: state.disk.get(path) ?? "", caret: null, highlight: null, historical: false, absent: false, note: v.behind ? `No earlier version of ${path} is known: this is how it is now.` : null };
}

// ---------- the ask box ----------
function submitAsk(via: "voice" | "text"): void {
  const words = askInput.value.trim();
  if (!words) return;
  flushSelection();
  const v = player.view();
  const s = shown();
  let viewing;
  if (v.behind && s.path && !s.absent) {
    const lines = editor.visibleLines();
    viewing = { path: s.path, content: s.raw, startLine: lines.start, endLine: lines.end, current: !s.historical };
  }
  state.via = via;
  player.submit(words, { selections: state.chips, viewing });
  state.chips = [];
  askInput.value = "";
  dictation = null;
  renderChips();
}

/** A selection is captured as it's made (its text, file and moment); its chip appears once it settles. */
function onSelect(sel: EditorSelection): void {
  const s = shown();
  if (!s.path || s.absent) return;
  state.pendingSel = player.chip(s.path, sel.startLine, sel.endLine, rawSlice(s.raw, sel.from, sel.to), !s.historical);
  window.clearTimeout(state.pendingSelTimer);
  state.pendingSelTimer = window.setTimeout(flushSelection, SELECTION_SETTLE_MS);
}

function flushSelection(): void {
  window.clearTimeout(state.pendingSelTimer);
  const chip = state.pendingSel;
  state.pendingSel = null;
  if (!chip) return;
  state.chips = [...state.chips, chip];
  renderChips();
}

function renderChips(): void {
  $("chips").replaceChildren(
    ...state.chips.map((c) => {
      const el = document.createElement("span");
      el.className = "sel-chip";
      el.dataset.id = String(c.id);
      el.title = c.text;
      const label = document.createElement("span");
      label.textContent = chipLabel(c);
      const x = document.createElement("button");
      x.type = "button";
      x.className = "chip-x";
      x.setAttribute("aria-label", `Remove ${chipLabel(c)}`);
      x.innerHTML = icon("x-mark", 12);
      x.onclick = () => {
        state.chips = state.chips.filter((k) => k.id !== c.id);
        renderChips();
      };
      el.append(label, x);
      return el;
    }),
  );
  $("chips").hidden = state.chips.length === 0;
}

// ---------- rendering ----------
let renderQueued = false;
function scheduleRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function setBanner(text: string, transient = false): void {
  const b = $("banner");
  b.hidden = !text;
  b.textContent = text;
  if (transient) window.setTimeout(() => b.textContent === text && (b.hidden = $("banner").dataset.sticky ? false : true), 4000);
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

let lastTabsKey = "";
let lastMarkers: TimelineMarker[] | null = null;
let lastMarkersLive = -1;

function render(): void {
  const v = player.view();
  // Following the driver: its new file comes into view.
  const agentPath = v.doc?.path ?? null;
  if (agentPath !== state.lastAgentPath) {
    state.lastAgentPath = agentPath;
    if (state.follow) state.viewPath = null;
  }
  const s = shown();

  // Editor (LF; the driver's offsets translated).
  const caret = s.caret === null ? null : lfOffset(s.raw, s.caret);
  const highlight = s.highlight ? { from: lfOffset(s.raw, s.highlight.from), to: lfOffset(s.raw, s.highlight.to) } : null;
  editor.render(s.path, toLf(s.raw), caret, highlight);
  $("history-note").hidden = !s.note;
  setText($("history-note"), s.note ?? "");

  // Tabs.
  const tabs = fileTabs([...player.paths(), ...state.opened], state.work.editing, state.work.unfinished);
  const tabsKey = JSON.stringify([tabs, s.path]);
  if (tabsKey !== lastTabsKey) {
    lastTabsKey = tabsKey;
    $("tab-list").replaceChildren(
      ...tabs.map((t) => {
        const b = document.createElement("button");
        b.className = "tab";
        b.type = "button";
        b.dataset.path = t.path;
        b.dataset.marker = t.marker ?? "";
        b.dataset.active = String(t.path === s.path);
        b.title = t.marker === "typing" ? `${t.path}: the driver is typing it` : t.marker === "unfinished" ? `${t.path}: an interruption left it unfinished` : t.path;
        b.textContent = t.path;
        if (t.marker) b.insertAdjacentHTML("beforeend", `<span class="marker ${t.marker}">${icon(t.marker === "typing" ? "pencil" : "exclamation-triangle", 12)}</span>`);
        b.onclick = () => openFile(t.path);
        return b;
      }),
    );
  }
  $("follow-btn").setAttribute("aria-pressed", String(state.follow));

  // Subtitles and tool chips.
  const sub = $("subtitle");
  sub.hidden = !v.subtitle;
  if (v.subtitle) {
    sub.dataset.role = v.subtitle.role;
    setText(sub, v.subtitle.text);
  }
  const chipsKey = v.command ? JSON.stringify([commandChipText(v.command), v.command.code, v.command.changed]) : "";
  const subChips = $("sub-chips");
  if (subChips.dataset.key !== chipsKey) {
    subChips.dataset.key = chipsKey;
    const els: HTMLElement[] = [];
    if (v.command) {
      const c = document.createElement("button");
      c.type = "button";
      c.id = "cmd-chip";
      c.className = `tool-chip${v.command.done && v.command.code !== 0 ? " bad" : ""}`;
      c.title = "Show in Tools";
      c.innerHTML = icon("play", 11);
      c.append(commandChipText(v.command));
      c.onclick = () => openPane("tools");
      els.push(c);
      if (v.command.changed.length > 0) {
        const w = document.createElement("button");
        w.type = "button";
        w.id = "warn-chip";
        w.className = "tool-chip warn";
        w.title = "The command changed files it shouldn't have — show in Tools";
        w.innerHTML = icon("exclamation-triangle", 11);
        w.append(`changed ${v.command.changed.join(", ")}`);
        w.onclick = () => openPane("tools");
        els.push(w);
      }
    }
    subChips.replaceChildren(...els);
  }

  // Behind live.
  const behind = $("behind-chip");
  behind.hidden = !v.behind;
  if (v.behind) {
    const text = `${formatClock(v.behindMs)} behind — back to live`;
    if (behind.dataset.text !== text) {
      behind.dataset.text = text;
      behind.innerHTML = icon("arrow-uturn-right", 12);
      behind.append(text);
    }
  }

  // Player bar.
  const play = $("pp-play");
  const playIcon = v.paused || v.pending ? "play" : "pause";
  if (play.dataset.icon !== playIcon) {
    play.dataset.icon = playIcon;
    play.innerHTML = icon(playIcon, 15);
    play.setAttribute("aria-label", playIcon === "play" ? "Play" : "Pause");
  }
  const label = playerStatus({ paused: v.paused, status: state.status, behind: v.behind, speed: v.speed, direction: v.direction, pending: v.pending });
  const statusEl = $("player-status");
  setText(statusEl, label);
  statusEl.dataset.status = v.pending ? "pending" : v.paused ? "paused" : v.behind ? "replaying" : state.status;
  const pct = (t: number) => (v.live > 0 ? `${(Math.min(t, v.live) / v.live) * 100}%` : "100%");
  $("tl-progress").style.width = pct(v.position);
  $("tl-playhead").style.left = pct(v.position);
  $("timeline").dataset.position = String(Math.round(v.position));
  $("timeline").dataset.live = String(Math.round(v.live));
  if (v.markers !== lastMarkers || Math.abs(v.live - lastMarkersLive) > 200) {
    lastMarkers = v.markers;
    lastMarkersLive = v.live;
    $("tl-markers").replaceChildren(
      ...v.markers.map((m) => {
        const el = document.createElement("i");
        el.className = "tl-marker";
        el.dataset.kind = m.kind;
        el.dataset.t = String(m.t);
        el.title = `${m.kind}: ${m.label} (${formatClock(m.t)})`;
        el.style.left = pct(m.t);
        el.onclick = (e) => {
          e.stopPropagation();
          player.seek(m.t);
        };
        return el;
      }),
    );
  }
  setText($("live-time-text"), v.behind ? `${formatClock(v.position)} / live ${formatClock(v.live)}` : `live ${formatClock(v.live)}`);
  $("live-time").classList.toggle("behind", v.behind);
}

function openFile(path: string): void {
  if (!state.opened.includes(path)) state.opened = [...state.opened, path];
  if (path === player.view().doc?.path) {
    state.viewPath = null;
  } else {
    state.follow = false;
    state.viewPath = path;
    send({ type: "open_file", path });
  }
  closeMenu();
  scheduleRender();
}

function closeMenu(): void {
  $("menu").hidden = true;
  $("menu-btn").setAttribute("aria-expanded", "false");
}

function renderMenu(): void {
  const items: HTMLElement[] = [];
  const header = document.createElement("div");
  header.className = "menu-header";
  header.textContent = state.files.length ? "Open file" : "No files in the workspace yet";
  items.push(header);
  for (const f of state.files) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "menu-item mono";
    b.dataset.path = f;
    b.innerHTML = icon("document", 13);
    b.append(f);
    b.onclick = () => openFile(f);
    items.push(b);
  }
  items.push(document.createElement("hr"));
  const sessionsHeader = document.createElement("div");
  sessionsHeader.className = "menu-header";
  sessionsHeader.textContent = "Sessions";
  items.push(sessionsHeader);
  for (const x of state.sessions.slice(0, 8)) {
    const b = document.createElement("button");
    b.type = "button";
    const current = x.id === state.sessionId;
    b.className = `menu-item switch-session${current ? " current" : ""}`;
    b.dataset.id = x.id;
    b.innerHTML = icon("queue-list", 13);
    b.append(current ? `${x.title} (this one)` : x.title);
    const badge = document.createElement("span");
    badge.className = "status-badge";
    badge.dataset.status = x.status;
    badge.textContent = LIST_STATUS_LABELS[x.status];
    b.append(badge);
    if (!current) b.onclick = () => location.assign(`/s/${encodeURIComponent(x.id)}`);
    items.push(b);
  }
  const all = document.createElement("button");
  all.type = "button";
  all.id = "all-sessions";
  all.className = "menu-item";
  all.innerHTML = icon("arrow-uturn-left", 13);
  all.append("All sessions");
  all.onclick = () => location.assign("/");
  const next = document.createElement("button");
  next.type = "button";
  next.id = "new-session";
  next.className = "menu-item";
  next.innerHTML = icon("plus", 13);
  next.append("New session");
  next.onclick = () => {
    closeMenu();
    showStart();
  };
  items.push(all, next);
  $("menu").replaceChildren(...items);
}

function openPane(pane: PaneId | null): void {
  state.pane = pane;
  if (pane) localStorage.setItem(PANE_KEY, pane);
  else localStorage.removeItem(PANE_KEY);
  const el = $("pane");
  el.hidden = pane === null;
  el.dataset.pane = pane ?? "";
  for (const id of ["chat", "tools", "settings"] as const) $(`pane-${id}`).hidden = pane !== id;
  setText($("pane-title"), pane ? PANE_TITLES[pane] : "");
  for (const b of document.querySelectorAll<HTMLButtonElement>(".rail-btn")) b.setAttribute("aria-pressed", String(b.dataset.pane === pane));
  if (pane === "chat") transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function addTranscript(entry: TranscriptEntry): void {
  const el = document.createElement("div");
  el.className = entry.role === "tool" ? "chip" : entry.role === "warning" ? "chip warning" : `msg ${entry.role}`;
  if (entry.role === "warning") el.innerHTML = icon("exclamation-triangle", 12);
  el.append(entry.text);
  el.dataset.role = entry.role;
  transcriptEl.append(el);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function termAppend(text: string, cls?: string): void {
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = text;
  terminalEl.append(span);
  terminalEl.scrollTop = terminalEl.scrollHeight;
}

function addToolCall(tool: string, target: string | undefined, result: string): void {
  const list = $("tool-calls");
  list.querySelector(".empty")?.remove();
  const el = document.createElement("div");
  el.className = "tool-call";
  el.dataset.tool = tool;
  el.title = result;
  const name = document.createElement("strong");
  name.textContent = tool;
  el.append(name, `${target ? ` ${target}` : ""} → ${result.split("\n")[0]}`);
  list.append(el);
  list.scrollTop = list.scrollHeight;
}

function renderModels(): void {
  for (const id of ["model-select", "start-model"]) {
    const sel = $<HTMLSelectElement>(id);
    const current = sel.value || state.defaultModel;
    sel.replaceChildren(
      ...state.models.map((m) => {
        const o = document.createElement("option");
        o.value = m.id;
        o.textContent = m.name && m.name !== m.id ? m.name : m.id;
        return o;
      }),
    );
    sel.value = state.models.some((m) => m.id === current) ? current : state.defaultModel;
  }
}

function applySettings(speed: number, muted: boolean): void {
  state.speed = baseSpeed(speed);
  $<HTMLInputElement>("speed").value = String(state.speed);
  setText($("speed-label"), `${state.speed} chars/s`);
  state.muted = muted || !speaker.supported;
  renderMute();
}

function renderMute(): void {
  const b = $("mute-btn");
  b.setAttribute("aria-pressed", String(state.muted));
  b.innerHTML = icon(state.muted ? "speaker-x-mark" : "speaker-wave", 14);
  b.append(state.muted ? "Muted" : "Voice on");
}

// ---------- server messages ----------
function handle(msg: ServerMessage): void {
  player.receive(msg);
  switch (msg.type) {
    case "hello":
      setBanner($("banner").dataset.sticky ?? "");
      state.status = msg.status;
      state.files = msg.files;
      state.work = msg.work;
      state.defaultModel = msg.defaultModel;
      if (!state.models.length) state.models = [{ id: msg.defaultModel, name: msg.defaultModel }];
      renderModels();
      $("workspace-input").setAttribute("placeholder", `${msg.defaultWorkspace} (new folder)`);
      applySettings(msg.settings.speed, msg.settings.muted);
      transcriptEl.replaceChildren();
      msg.transcript.forEach(addTranscript);
      player.receive({ type: "status", status: msg.status });
      player.restoreLiveDoc(msg.liveDoc);
      if (msg.session) {
        state.sessionActive = true;
        state.sessionId = msg.session.id;
        state.title = msg.session.title;
        state.live = !msg.resumed;
        state.workspace = msg.session.workspace;
        if (location.pathname !== `/s/${msg.session.id}`) history.replaceState(null, "", `/s/${encodeURIComponent(msg.session.id)}`);
        setText($("workspace-path"), msg.session.workspaceLabel);
        $("workspace-path").title = msg.session.workspace;
        $("start-screen").hidden = true;
        home.show(false);
        $("resumed-note").hidden = !msg.resumed;
        // A stored session reopens its files as tabs (the timeline itself starts empty).
        if (msg.resumed && !msg.liveDoc && !state.opened.length) {
          state.opened = resumedTabs(msg.files, msg.work.unfinished);
          for (const p of state.opened) send({ type: "open_file", path: p });
          state.viewPath = state.opened[0] ?? null;
        }
        askInput.focus();
      } else {
        // The sessions home (an unknown /s/<id> lands here too).
        state.sessionActive = false;
        state.sessionId = undefined;
        if (location.pathname !== "/") history.replaceState(null, "", "/");
        showLobby();
      }
      $("settings-agent").title = msg.agentLabel;
      updateTitle();
      break;
    case "agent":
      $("settings-agent").title = msg.agentLabel;
      break;
    case "sessions":
      state.sessions = msg.sessions;
      {
        const own = msg.sessions.find((x) => x.id === state.sessionId);
        if (own) state.live = own.status !== "ended";
      }
      home.update(msg.sessions);
      if (!state.sessionActive) showLobby();
      if (!$("menu").hidden) renderMenu();
      updateTitle();
      break;
    case "session_gone":
      location.assign("/");
      break;
    case "models":
      state.models = msg.models;
      state.defaultModel = msg.defaultModel;
      renderModels();
      break;
    case "status":
      state.status = msg.status;
      if (msg.status !== "idle") $("resumed-note").hidden = true;
      updateTitle();
      askInput.placeholder = msg.status === "waiting" ? "Answer the driver… (Enter sends)" : "Ask or instruct… (typing pauses the driver; Enter sends)";
      break;
    case "session_started":
      state.sessionActive = true;
      state.wantStart = false;
      state.sessionId = msg.session.id;
      state.title = msg.session.title;
      state.live = true;
      history.pushState(null, "", `/s/${encodeURIComponent(msg.session.id)}`);
      home.show(false);
      $("resumed-note").hidden = true;
      updateTitle();
      state.workspace = msg.session.workspace;
      state.opened = [];
      state.viewPath = null;
      state.follow = true;
      state.disk.clear();
      state.chips = [];
      state.pendingSel = null;
      renderChips();
      player.reset();
      setText($("workspace-path"), msg.session.workspaceLabel);
      $("workspace-path").title = msg.session.workspace;
      $<HTMLSelectElement>("model-select").value = msg.session.model;
      transcriptEl.replaceChildren();
      terminalEl.replaceChildren();
      $("tool-calls").innerHTML = '<span class="empty">The driver\'s tool calls show here.</span>';
      $("start-screen").hidden = true;
      askInput.focus();
      break;
    case "transcript":
      addTranscript(msg.entry);
      break;
    case "speak":
      if (state.muted || !speaker.supported) send({ type: "speech_done", id: msg.id });
      else speaker.speak(msg.id, msg.text);
      break;
    case "speech_stop":
      speaker.cancel();
      break;
    case "editor_saved":
      state.disk.set(msg.path, msg.content);
      break;
    case "files":
      state.files = msg.files;
      renderMenu();
      // The workspace changed (a save, a command): read opened tabs again.
      for (const p of state.opened) if (p !== player.view().doc?.path) send({ type: "open_file", path: p });
      break;
    case "work_files":
      state.work = { editing: msg.editing, unfinished: msg.unfinished };
      break;
    case "file_content":
      if (msg.content === null) setBanner(`Could not open ${msg.path}`, true);
      else state.disk.set(msg.path, msg.content);
      break;
    case "term_start":
      termAppend(`$ ${msg.command}\n`, "cmd");
      break;
    case "term_data":
      termAppend(msg.data);
      break;
    case "term_exit":
      termAppend(`[exit ${msg.code ?? "?"}${msg.timedOut ? ", timed out" : ""}${msg.killed ? ", killed" : ""}]\n`, msg.code === 0 ? "exit-ok" : "exit-bad");
      if (msg.changed?.length) termAppend(`[warning: the command changed ${msg.changed.join(", ")}]\n`, "exit-bad");
      termAppend("\n");
      break;
    case "tool_result":
      addToolCall(msg.tool, msg.target, msg.result);
      break;
    case "settings":
      applySettings(msg.settings.speed, msg.settings.muted);
      break;
    case "error":
      setBanner(msg.message, true);
      if (onStartScreen()) {
        $("start-error").hidden = false;
        $("start-error").textContent = msg.message;
        $<HTMLButtonElement>("start-btn").disabled = false;
      }
      break;
  }
  scheduleRender();
}

// ---------- controls ----------
function wireControls(): void {
  $("pp-rewind").innerHTML = icon("backward", 15);
  $("pp-step-back").innerHTML = icon("chevron-left", 15);
  $("pp-step-forward").innerHTML = icon("chevron-right", 15);
  $("pp-forward").innerHTML = icon("forward", 15);
  $("pp-rewind").onclick = () => player.cycleSpeed(-1);
  $("pp-step-back").onclick = () => player.step(-1);
  $("pp-play").onclick = () => player.playPause();
  $("pp-step-forward").onclick = () => player.step(1);
  $("pp-forward").onclick = () => player.cycleSpeed(1);
  $("behind-chip").onclick = () => player.goLive();
  $("timeline").addEventListener("click", (e) => {
    const r = $("timeline").getBoundingClientRect();
    const live = player.view().live;
    if (r.width > 0) player.seek(Math.round(((e.clientX - r.left) / r.width) * live));
  });

  $("follow-btn").innerHTML = icon("map-pin", 13);
  $("follow-btn").append("Follow");
  $("follow-btn").onclick = () => {
    state.follow = !state.follow;
    if (state.follow) state.viewPath = null;
    scheduleRender();
  };
  $("menu-btn").innerHTML = icon("ellipsis-horizontal", 16);
  $("menu-btn").onclick = () => {
    const open = $("menu").hidden;
    if (open) renderMenu();
    $("menu").hidden = !open;
    $("menu-btn").setAttribute("aria-expanded", String(open));
  };
  document.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (!$("menu").hidden && !t.closest("#menu, #menu-btn")) closeMenu();
  });

  for (const b of document.querySelectorAll<HTMLButtonElement>(".rail-btn")) {
    const id = b.dataset.pane as PaneId;
    b.innerHTML = icon(PANE_ICONS[id], 18);
    b.onclick = () => openPane(togglePane(state.pane, id));
  }

  $("speed").addEventListener("input", (e) => {
    const v = baseSpeed(Number((e.target as HTMLInputElement).value));
    setText($("speed-label"), `${v} chars/s`);
    send({ type: "settings", speed: v });
  });
  $("mute-btn").onclick = () => {
    state.muted = !state.muted;
    if (state.muted) speaker.cancel().forEach((id) => send({ type: "speech_done", id }));
    renderMute();
    send({ type: "settings", muted: state.muted });
  };
  $("handsfree-btn").onclick = () => {
    const on = !listener.isHandsFree;
    listener.setHandsFree(on);
    $("handsfree-btn").setAttribute("aria-pressed", String(on));
  };
  $("rate").addEventListener("input", (e) => {
    speaker.rate = clampRate(Number((e.target as HTMLInputElement).value));
    setText($("rate-label"), `${speaker.rate.toFixed(2)}×`);
  });
  $("model-select").addEventListener("change", () => {
    $<HTMLSelectElement>("start-model").value = $<HTMLSelectElement>("model-select").value;
    if (state.sessionActive) setBanner("The model applies to the next session (⋯ → New session).", true);
  });
  $("term-clear").onclick = () => terminalEl.replaceChildren();

  // The ask box is the control: the first keystroke pauses, clearing resumes, Enter sends and resumes.
  askInput.addEventListener("input", () => player.askInput(askInput.value));
  $("ask-form").addEventListener("submit", (e) => {
    e.preventDefault();
    submitAsk("text");
  });
  editor.onSelect = onSelect;

  // Push-to-talk: hold the mic button.
  const ptt = (el: HTMLElement) => {
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      listener.pttStart();
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) el.addEventListener(ev, () => listener.pttEnd());
  };
  $("mic-btn").insertAdjacentHTML("afterbegin", icon("microphone", 18));
  ptt($("mic-btn"));
  ptt($("task-mic"));

  // The player's keys win over the ask box's word jumps (Option/Alt+arrows) while the app is focused.
  window.addEventListener(
    "keydown",
    (e) => {
      if (onStartScreen()) return;
      const action = playerKey(e);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      if (action.kind === "step") player.step(action.dir);
      else if (action.kind === "speed") player.cycleSpeed(action.dir);
      else if (action.kind === "playPause") player.playPause();
      else if (action.kind === "live") player.goLive();
    },
    { capture: true },
  );

  // The ask box keeps focus: clicks elsewhere (the editor, the player) return it there.
  document.addEventListener("mouseup", (e) => {
    if (onStartScreen()) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, select, textarea, [data-keep-focus]")) return;
    askInput.focus({ preventScroll: true });
  });

  $("start-back").onclick = () => {
    state.wantStart = false;
    $("start-screen").hidden = true;
    if (!state.sessionActive) showLobby();
  };
  $("resumed-note").onclick = () => {
    $("resumed-note").hidden = true;
    openPane("chat");
  };
  for (const ev of ["focus", "blur"]) window.addEventListener(ev, updateAudible);
  document.addEventListener("visibilitychange", updateAudible);
  // Back / forward between the home and a session: load that page.
  window.addEventListener("popstate", () => location.reload());

  $("start-btn").onclick = async () => {
    const task = $<HTMLTextAreaElement>("task").value.trim();
    if (!task) {
      $("start-error").hidden = false;
      $("start-error").textContent = "Tell me what to build first.";
      return;
    }
    $("start-error").hidden = true;
    $<HTMLButtonElement>("start-btn").disabled = true;
    let model = $<HTMLSelectElement>("start-model").value || undefined;
    // First run: the pre-selected agent becomes the choice (the server switches before the session starts).
    if (startAgent.pendingFirstRun) {
      if (!(await startAgent.save())) {
        $<HTMLButtonElement>("start-btn").disabled = false;
        $("start-error").hidden = false;
        $("start-error").textContent = "Choose an agent first (see above).";
        return;
      }
      // The model list still shows the previous backend's models: use the new one's default.
      model = startAgent.currentModel || undefined;
    }
    send({ type: "start", task, workspace: $<HTMLInputElement>("workspace-input").value.trim() || undefined, model });
  };

  // Layout: an open pane overlays the editor in a narrow window; the caret stays above the subtitles.
  new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect.width ?? 0;
    $("main").dataset.narrow = String(isNarrow(w));
  }).observe($("main"));
  new ResizeObserver((entries) => {
    const h = entries[0]?.contentRect.height ?? 0;
    editor.obscuredBottom = h > 0 ? Math.ceil(h) + 14 : 0;
    $("editor-area").style.setProperty("--sub-h", `${editor.obscuredBottom}px`);
  }).observe($("subtitles"));
}

function wireVoices(): void {
  const sel = $<HTMLSelectElement>("voice-select");
  const fill = () => {
    const english = filterEnglishVoices(speaker.voices());
    const list = english.length ? english : speaker.voices();
    if (!list.length) return;
    const prev = sel.value;
    sel.replaceChildren(
      ...list.map((v) => {
        const o = document.createElement("option");
        o.value = v.name;
        o.textContent = `${v.name} (${v.lang})`;
        return o;
      }),
    );
    const chosen = list.find((v) => v.name === prev) ?? pickDefaultVoice(list);
    if (chosen) {
      sel.value = chosen.name;
      speaker.voice = chosen;
    }
  };
  fill();
  if (speaker.supported) window.speechSynthesis.addEventListener?.("voiceschanged", fill);
  sel.addEventListener("change", () => (speaker.voice = speaker.voices().find((v) => v.name === sel.value)));
}

function checkSupport(): void {
  const missing: string[] = [];
  if (!listener.supported) missing.push("speech recognition");
  if (!speaker.supported) missing.push("speech synthesis");
  if (missing.length) {
    const text = `This browser doesn't support ${missing.join(" and ")} — use Chrome for voice. Typing still works.`;
    $("banner").dataset.sticky = text;
    setBanner(text);
    if (!listener.supported) for (const id of ["mic-btn", "handsfree-btn", "task-mic"]) $<HTMLButtonElement>(id).disabled = true;
    if (!speaker.supported) state.muted = true;
  }
}

state.audible = audibleNow({ visibility: document.visibilityState, focused: document.hasFocus() });

// Test/automation hooks.
(window as unknown as { __pairpilot: unknown }).__pairpilot = {
  editorText: () => editor.text,
  editorPath: () => editor.path,
  status: () => state.status,
  view: () => player.view(),
  chips: () => state.chips,
};

wireControls();
wireVoices();
checkSupport();
renderMenu();
renderChips();
openPane(state.pane);
void startAgent.load();
void settingsAgent.load();
render();
setInterval(scheduleRender, 250);
connect();
