import "./styles.css";
import { CodeEditor } from "./editor";
import { Speaker, pickDefaultVoice } from "./tts";
import { Listener } from "./stt";
import { listedFiles } from "./workFiles";
import type { AgentStatus, ClientMessage, ModelInfo, ServerMessage, TranscriptEntry } from "../shared/protocol";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const STATUS_LABEL: Record<AgentStatus | "listening" | "paused", string> = {
  idle: "Idle",
  thinking: "Thinking…",
  speaking: "Speaking",
  typing: "Typing",
  running: "Running",
  waiting: "Waiting for you",
  listening: "Listening",
  paused: "Paused",
};

// ---------- state ----------
const state = {
  status: "idle" as AgentStatus,
  paused: false,
  listening: false,
  muted: false,
  follow: true,
  sessionActive: false,
  agentDoc: null as { path: string; text: string; caret: number | null } | null,
  files: [] as string[],
  /** Files mid-work: the one being typed (maybe not on disk yet) and partly edited ones. */
  work: { editing: null as string | null, unfinished: [] as string[] },
  defaultModel: "",
  models: [] as ModelInfo[],
  lastSpeed: 18,
  instant: false,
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
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  socket = ws;
  ws.onopen = () => {
    send({ type: "settings", muted: state.muted || !speaker.supported });
    while (outbox.length) ws.send(JSON.stringify(outbox.shift()));
  };
  ws.onmessage = (ev) => handle(JSON.parse(String(ev.data)) as ServerMessage);
  ws.onclose = () => {
    setBanner("Disconnected from the PairPilot server — retrying…", true);
    setTimeout(connect, 1000);
  };
}

// ---------- components ----------
const editor = new CodeEditor($("editor"));
const transcriptEl = $("transcript");
const terminalEl = $("terminal");
const captionEl = $("caption");
const interimEl = $("interim");

const speaker = new Speaker({
  onCaption: (s) => {
    captionEl.hidden = !s;
    captionEl.textContent = s ?? "";
  },
  onStart: (id) => send({ type: "speech_started", id }),
  onDone: (id) => send({ type: "speech_done", id }),
  onSpeakingChange: () => renderStatus(),
});

/** Ids cut off by a barge-in; reported done if no utterance follows (so the agent doesn't hang). */
let bargeTimer: number | undefined;
function bargeIn(): void {
  const cut = speaker.cancel();
  if (cut.length === 0) return;
  window.clearTimeout(bargeTimer);
  bargeTimer = window.setTimeout(() => cut.forEach((id) => send({ type: "speech_done", id })), 5000);
}

function onStartScreen(): boolean {
  return !$("start-screen").hidden;
}

const listener = new Listener({
  onInterim: (text) => {
    if (onStartScreen()) {
      $("task-interim").textContent = text;
      return;
    }
    interimEl.hidden = !text;
    interimEl.textContent = text;
    const ring = document.querySelector<HTMLElement>("#mic-btn .ring");
    ring?.style.setProperty("--level", String(1 + Math.min(0.35, text.length / 400)));
  },
  onFinal: (text) => {
    if (onStartScreen()) {
      const task = $<HTMLTextAreaElement>("task");
      task.value = (task.value ? `${task.value} ` : "") + text;
      $("task-interim").textContent = "";
      return;
    }
    utter(text, "voice");
  },
  onListening: (on) => {
    state.listening = on;
    $("mic-btn").classList.toggle("listening", on);
    $("task-mic").classList.toggle("listening", on);
    renderStatus();
  },
  onBargeIn: () => bargeIn(),
  echoReference: () => (listener.isHandsFree ? speaker.echoReference() : ""),
  onError: (m) => setBanner(m),
});

function utter(text: string, via: "voice" | "text"): void {
  const t = text.trim();
  if (!t) return;
  window.clearTimeout(bargeTimer);
  // The navigator is talking: stop our own voice right away; the server interrupts the tool.
  if (speaker.speaking && state.status !== "waiting") speaker.cancel();
  send({ type: "utterance", text: t, via });
}

// ---------- rendering ----------
function setBanner(text: string, transient = false): void {
  const b = $("banner");
  b.hidden = !text;
  b.textContent = text;
  if (transient) window.setTimeout(() => b.textContent === text && (b.hidden = true), 4000);
}

function setWorkspaceLabel(ws: string): void {
  const el = $("workspace-path");
  const bdi = document.createElement("bdi");
  bdi.textContent = ws;
  el.replaceChildren(bdi);
  el.title = ws;
}

function renderStatus(): void {
  const pill = $("status-pill");
  let s: keyof typeof STATUS_LABEL = state.status;
  if (state.paused) s = "paused";
  else if (state.listening && (state.status === "idle" || state.status === "waiting" || !speaker.speaking)) s = "listening";
  pill.dataset.status = s;
  $("status-text").textContent = STATUS_LABEL[s];
  $("pause-btn").textContent = state.paused ? "Resume" : "Pause";
}

function addTranscript(entry: TranscriptEntry): void {
  const el = document.createElement("div");
  if (entry.role === "tool") el.className = "chip";
  else el.className = `msg ${entry.role}`;
  el.textContent = entry.text;
  el.dataset.role = entry.role;
  transcriptEl.append(el);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function renderFiles(): void {
  const ul = $("file-list");
  const onDisk = new Set(state.files);
  ul.replaceChildren(
    ...listedFiles(state.files, state.work).map((f) => {
      const li = document.createElement("li");
      li.textContent = f;
      li.dataset.path = f;
      const editing = f === state.work.editing;
      const unfinished = state.work.unfinished.includes(f);
      li.title = editing
        ? `${f}: the driver is typing it${onDisk.has(f) ? "" : " (new, not saved yet)"}`
        : unfinished
          ? `${f}: partly edited, the driver will finish it`
          : f;
      li.classList.toggle("active", f === editor.path);
      li.classList.toggle("agent", f === state.agentDoc?.path);
      li.classList.toggle("editing", editing);
      li.classList.toggle("unfinished", unfinished && !editing);
      li.classList.toggle("virtual", !onDisk.has(f));
      li.onclick = () => {
        if (state.agentDoc?.path === f) {
          setFollow(true);
          return;
        }
        setFollow(false);
        send({ type: "open_file", path: f });
      };
      return li;
    }),
  );
}

function setEditorTitle(): void {
  $("editor-path").textContent = editor.path ?? "—";
  const agentHere = state.agentDoc && editor.path === state.agentDoc.path;
  $("editor-badge").textContent = agentHere ? (state.status === "typing" ? "● driver typing" : "● driver's file") : editor.path ? "viewing (read-only)" : "";
}

function setFollow(on: boolean): void {
  state.follow = on;
  $<HTMLInputElement>("follow").checked = on;
  if (on && state.agentDoc) showAgentDoc();
  renderFiles();
}

function showAgentDoc(): void {
  const d = state.agentDoc;
  if (!d) return;
  editor.show(d.path, d.text, d.caret);
  setEditorTitle();
  renderFiles();
}

/** True when agent edits to `path` should be applied to the visible editor incrementally. */
function agentVisible(path: string): boolean {
  return editor.path === path && (state.follow || state.agentDoc?.path === path);
}

function termAppend(text: string, cls?: string): void {
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = text;
  terminalEl.append(span);
  terminalEl.scrollTop = terminalEl.scrollHeight;
}

function renderModels(): void {
  for (const id of ["model-select", "start-model"]) {
    const sel = $<HTMLSelectElement>(id);
    const current = sel.value || state.defaultModel;
    sel.replaceChildren(
      ...state.models.map((m) => {
        const o = document.createElement("option");
        o.value = m.id;
        o.textContent = m.name && m.name !== m.id ? `${m.name}` : m.id;
        return o;
      }),
    );
    if (state.models.some((m) => m.id === current)) sel.value = current;
  }
}

// ---------- server messages ----------
function handle(msg: ServerMessage): void {
  switch (msg.type) {
    case "hello":
      setBanner($("banner").dataset.sticky ?? "");
      state.status = msg.status;
      state.paused = msg.paused;
      state.files = msg.files;
      state.work = msg.work;
      if (msg.liveDoc) state.agentDoc = { path: msg.liveDoc.path, text: msg.liveDoc.content, caret: msg.liveDoc.content.length };
      state.defaultModel = msg.defaultModel;
      if (!state.models.length) state.models = [{ id: msg.defaultModel, name: msg.defaultModel }];
      renderModels();
      $("workspace-input").setAttribute("placeholder", `${msg.defaultWorkspace} (new folder)`);
      applySettings(msg.settings.speed, msg.settings.muted);
      transcriptEl.replaceChildren();
      msg.transcript.forEach(addTranscript);
      if (msg.session) {
        state.sessionActive = true;
        setWorkspaceLabel(msg.session.workspace);
        $("start-screen").hidden = true;
      }
      if (msg.agentKind === "fake") document.title = "PairPilot (fake driver)";
      renderFiles();
      renderStatus();
      break;
    case "models":
      state.models = msg.models;
      state.defaultModel = msg.defaultModel;
      renderModels();
      break;
    case "status":
      state.status = msg.status;
      if (msg.status !== "waiting") $<HTMLInputElement>("ask-input").placeholder = "Ask or instruct… (hold Space to talk)";
      renderStatus();
      setEditorTitle();
      break;
    case "session_started":
      state.sessionActive = true;
      state.agentDoc = null;
      setWorkspaceLabel(msg.session.workspace);
      $<HTMLSelectElement>("model-select").value = msg.session.model;
      transcriptEl.replaceChildren();
      terminalEl.replaceChildren();
      editor.show("", "");
      $("start-screen").hidden = true;
      setEditorTitle();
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
    case "editor_open":
      state.agentDoc = { path: msg.path, text: msg.content, caret: msg.content.length };
      if (state.follow || editor.path === msg.path) showAgentDoc();
      break;
    case "editor_insert": {
      const d = state.agentDoc;
      if (!d || d.path !== msg.path) break;
      d.text = d.text.slice(0, msg.at) + msg.text + d.text.slice(msg.at);
      d.caret = msg.at + msg.text.length;
      if (agentVisible(msg.path)) editor.insert(msg.at, msg.text);
      break;
    }
    case "editor_delete": {
      const d = state.agentDoc;
      if (!d || d.path !== msg.path) break;
      d.text = d.text.slice(0, msg.from) + d.text.slice(msg.to);
      d.caret = msg.from;
      if (agentVisible(msg.path)) editor.delete(msg.from, msg.to);
      break;
    }
    case "editor_highlight":
      if (agentVisible(msg.path)) editor.highlight(msg.from, msg.to);
      break;
    case "editor_rollback":
    case "editor_saved": {
      if (state.agentDoc?.path === msg.path) {
        state.agentDoc.text = msg.content;
        state.agentDoc.caret = null;
      }
      if (editor.path === msg.path) {
        if (editor.text !== msg.content) editor.show(msg.path, msg.content);
        editor.clearMarks();
      }
      setEditorTitle();
      break;
    }
    case "files":
      state.files = msg.files;
      renderFiles();
      break;
    case "work_files":
      state.work = { editing: msg.editing, unfinished: msg.unfinished };
      renderFiles();
      break;
    case "file_content":
      if (msg.content === null) setBanner(`Could not open ${msg.path}`, true);
      else {
        editor.show(msg.path, msg.content);
        setEditorTitle();
        renderFiles();
      }
      break;
    case "term_start":
      termAppend(`$ ${msg.command}\n`, "cmd");
      break;
    case "term_data":
      termAppend(msg.data);
      break;
    case "term_exit":
      termAppend(`[exit ${msg.code ?? "?"}${msg.timedOut ? ", timed out" : ""}${msg.killed ? ", killed" : ""}]\n\n`, msg.code === 0 ? "exit-ok" : "exit-bad");
      break;
    case "settings":
      applySettings(msg.settings.speed, msg.settings.muted);
      break;
    case "paused":
      state.paused = msg.paused;
      if (msg.paused) speaker.pause();
      else speaker.resume();
      renderStatus();
      break;
    case "waiting_for_navigator":
      $<HTMLInputElement>("ask-input").placeholder = "Answer the driver… (hold Space to talk)";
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
}

function applySettings(speed: number, muted: boolean): void {
  state.instant = speed <= 0;
  if (speed > 0) state.lastSpeed = speed;
  const slider = $<HTMLInputElement>("speed");
  slider.value = String(Math.max(5, Math.min(80, state.lastSpeed)));
  $("speed-label").textContent = state.instant ? "instant" : `${speed} cps`;
  $("instant-btn").setAttribute("aria-pressed", String(state.instant));
  state.muted = muted || !speaker.supported;
  $("mute-btn").setAttribute("aria-pressed", String(state.muted));
}

// ---------- controls ----------
function wireControls(): void {
  $("speed").addEventListener("input", (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    send({ type: "settings", speed: v });
    $("speed-label").textContent = `${v} cps`;
  });
  $("instant-btn").onclick = () => send({ type: "settings", speed: state.instant ? state.lastSpeed : 0 });
  $("mute-btn").onclick = () => {
    state.muted = !state.muted;
    if (state.muted) speaker.cancel().forEach((id) => send({ type: "speech_done", id }));
    $("mute-btn").setAttribute("aria-pressed", String(state.muted));
    send({ type: "settings", muted: state.muted });
  };
  $("handsfree-btn").onclick = () => {
    const on = !listener.isHandsFree;
    listener.setHandsFree(on);
    $("handsfree-btn").setAttribute("aria-pressed", String(on));
  };
  $("rate").addEventListener("input", (e) => (speaker.rate = Number((e.target as HTMLInputElement).value)));
  $("pause-btn").onclick = () => send({ type: state.paused ? "resume" : "pause" });
  $("stop-btn").onclick = () => {
    speaker.cancel();
    send({ type: "stop" });
  };
  $("new-btn").onclick = () => {
    $("start-screen").hidden = false;
    $<HTMLButtonElement>("start-btn").disabled = false;
    $<HTMLTextAreaElement>("task").focus();
  };
  $("follow").addEventListener("change", (e) => setFollow((e.target as HTMLInputElement).checked));
  $("model-select").addEventListener("change", () => {
    $<HTMLSelectElement>("start-model").value = $<HTMLSelectElement>("model-select").value;
    if (state.sessionActive) setBanner("Model changes apply to the next session (New).", true);
  });
  $("term-clear").onclick = () => terminalEl.replaceChildren();

  $("ask-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>("ask-input");
    utter(input.value, "text");
    input.value = "";
    input.placeholder = "Ask or instruct… (hold Space to talk)";
  });

  // Push-to-talk: mic button (hold) and Space (when not typing in a field).
  const mic = $("mic-btn");
  const pttDown = () => {
    if (speaker.speaking) bargeIn();
    listener.pttStart();
  };
  mic.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    pttDown();
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) mic.addEventListener(ev, () => listener.pttEnd());
  const taskMic = $("task-mic");
  taskMic.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    listener.pttStart();
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) taskMic.addEventListener(ev, () => listener.pttEnd());

  const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat || isField(e.target) || onStartScreen()) return;
    e.preventDefault();
    pttDown();
  });
  window.addEventListener("keyup", (e) => {
    if (e.code !== "Space" || isField(e.target)) return;
    e.preventDefault();
    listener.pttEnd();
  });

  $("start-btn").onclick = () => {
    const task = $<HTMLTextAreaElement>("task").value.trim();
    if (!task) {
      $("start-error").hidden = false;
      $("start-error").textContent = "Tell me what to build first.";
      return;
    }
    $("start-error").hidden = true;
    $<HTMLButtonElement>("start-btn").disabled = true;
    send({ type: "start", task, workspace: $<HTMLInputElement>("workspace-input").value.trim() || undefined, model: $<HTMLSelectElement>("start-model").value || undefined });
  };
}

function wireVoices(): void {
  const sel = $<HTMLSelectElement>("voice-select");
  const fill = () => {
    const voices = speaker.voices().filter((v) => v.lang?.toLowerCase().startsWith("en"));
    const list = voices.length ? voices : speaker.voices();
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
    const text = `This browser doesn't support ${missing.join(" and ")} — use Chrome for voice. Typing questions still works.`;
    $("banner").dataset.sticky = text;
    setBanner(text);
    if (!listener.supported) {
      for (const id of ["mic-btn", "handsfree-btn", "task-mic"]) $<HTMLButtonElement>(id).disabled = true;
    }
    if (!speaker.supported) state.muted = true;
  }
}

// Test/automation hooks.
(window as unknown as { __pairpilot: unknown }).__pairpilot = {
  editorText: () => editor.text,
  editorPath: () => editor.path,
  status: () => state.status,
};

wireControls();
wireVoices();
checkSupport();
renderStatus();
connect();
