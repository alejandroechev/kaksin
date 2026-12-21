# User guide

How to use Kaksin: following the driver's edits, steering it, replaying what happened, and tuning it.

[← Back to README](../README.md)

## Contents

- [The screen](#the-screen)
- [Each edit is a chapter](#each-edit-is-a-chapter)
- [The agent's changes, always visible](#the-agents-changes-always-visible)
- [Chapters and the Changes pane](#chapters-and-the-changes-pane)
- [The file header](#the-file-header)
- [The ask box](#the-ask-box)
- [What's said: a card in the middle](#whats-said-a-card-in-the-middle)
- [Thinking](#thinking)
- [The player](#the-player)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Asking about the moment you're looking at](#asking-about-the-moment-youre-looking-at)
- [Selection chips](#selection-chips)
- [Panes](#panes)
- [The file explorer](#the-file-explorer)
- [Voices](#voices)
- [Settings](#settings)
- [The backend's own tools](#the-backends-own-tools)

Related: [Take the wheel](take-the-wheel.md) · [Design boards](design-boards.md) · [Sessions](sessions.md) · [Safety](safety.md)

## The screen

The screen shows the present, and how it got there:

- **At the top, the [file header](#the-file-header)**, in two rows: the file, its edit and title (and the change counts), then the toggles and actions.
- **In the middle, the editor** with subtitles.
- **Below it, the [player bar](#the-player)** with its chapter timeline, then the [ask box](#the-ask-box).
- **On the right, an icon rail** for the Changes, Files, Chat, Tools, Settings and Shortcuts panes (and Boards). **Changes** is open until you close it.

## Each edit is a chapter

![An edit's chapter card, before it types](screenshots/11-edit-card.png)

The driver doesn't just start typing somewhere. Every edit (`type_code` or `replace_code`) is a short, recorded ritual:

1. **Card.** A chapter card slides in over the editor: `Edit 3 of 7 · fizzbuzz.js · lines 4–5`, the edit's **title** ("Handle 15 first") and what it does (`replace · +2 −1`). "Of 7" counts the edits so far.
2. **Camera.** The editor glides to the lines about to change and outlines them.
3. **Narration first.** The explanation is spoken (and subtitled) **in full before anything is typed**.
4. **Countdown.** A ring on the card counts down the **pause between edits**. Then the card slides away and the typing starts.

When the next edit is in **another file**, a short interstitial says so first ("fizzbuzz.js → fizzbuzz.test.js · new file", with the reason).

![The file-switch interstitial](screenshots/12-file-switch.png)

### Pacing settings

| Setting | Range / default | What it does |
| --- | --- | --- |
| **Pause between edits** | 0–10 s, default 1.2 s | Right after an edit, half lingers on the edit just made (or the interstitial, when the next edit is in another file); the other half is the new card's countdown, so the tool call that just finished isn't held up. When something else came between (it spoke, ran a command, asked you), the card counts down the whole pause (an interstitial still gets half). |
| **Pause between changes** | 0–10 s, default 0.8 s | Within one edit that changes several places (a replacement diffed into regions, a built-in edit), it lingers on each finished change, then moves to the next one and starts it at once. |
| **Narrate before typing** | on by default | Turn it off to put the narration back during the typing. |

Both pauses:

- shrink with the player's speed (at 2× a 1.2 s pause is 0.6 s);
- wait while you're paused, rewound or at the wheel;
- are recorded on the timeline like everything else, so a rewind replays them.

### Titles

`type_code` and `replace_code` take an optional short `title` (every backend; the system prompt asks for one). Without one, the explanation's first sentence is the title.

### Only what changes is typed

A `replace_code` — or a `type_code` that overwrites an existing file — is diffed first: lines, then the characters inside changed lines.

- Unchanged lines never move.
- Only the differences are erased and typed, from the bottom up.
- The saved file is byte-for-byte what the driver asked for.

## The agent's changes, always visible

![Change marks: a removed block's marker and its tooltip](screenshots/13-change-marks.png)

The editor marks what the driver changed:

- **Green** gutter bars on added lines, **amber** on modified ones, and a faint tint on both.
- A **red marker** where lines were removed. Hover it to see them.
- A narrow **ruler** on the right marks every change in the file. Click a tick to jump there.
- **Inline diff** shows the removed and replaced lines struck through in red, between the current ones (read-only). **Off** hides the marks.

![The inline diff: removed lines struck through](screenshots/14-inline-diff.png)

**The change bar** sums it up (`+3 −1 ~2 since session start`) and picks the **baseline**:

- *since session start* (the default);
- *since your last message*;
- *this edit* (the one at the playhead).

**Next change** / ↑ — or <kbd>Option</kbd>+<kbd>↓</kbd> / <kbd>Option</kbd>+<kbd>↑</kbd> — jump between the changes.

**The marks are live:**

- They show **while the driver is still typing**: computed against the live document, at most every 200 ms (a last recompute always follows), and exactly on save.
- The line under its caret gets a brighter, pulsing bar until the edit saves.
- They stay right while it types in the middle of a file.
- When you're rewound, they compare that moment's version.
- A reload keeps them: the server remembers each file as it was before its first edit.

## Chapters and the Changes pane

![Chapters on the timeline, and the Changes pane](screenshots/15-chapters-changes.png)

- **The timeline is chapters.** The player's bar is split into one segment per edit (after a lead-in), YouTube-style. Hover a segment for its card: time, `edit n`, title, file, `+/−` and a preview of the diff. Click anywhere to jump there.
- **The Changes pane** (the first rail icon, open by default) lists the edits **in time order**, like the timeline: each with its title, its file, time and `+/−`.
  - The edit at the playhead is highlighted, with its diff.
  - Click an edit to jump to the start of its chapter.
  - **Group by file** (this tab's own toggle, off by default) groups them by file instead, with each file's `+/−` totals. Click a file to collapse it.
- **No jump to the end of the file.** Opening a file for an edit puts no caret at its end — it appears where the typing starts — so Follow scroll (and a seek to an edit) goes straight to the edit's lines.

## The file header

![The two-row file header](screenshots/19-header.png)

One file header, no tabs, in two rows (they wrap on a narrow window or a phone):

- **Row 1:** `fizzbuzz.js · edit 4 of 7 · Handle 15 first`, a ✎ while the driver is typing that file, ⚠ when an interruption left it unfinished, and the change counts.
- **Row 2:** the toggles and actions — Follow file, Follow scroll, the change marks' view and baseline, next / previous change, Open file…, Sessions, and [Take the wheel](take-the-wheel.md).

| Control | What it does |
| --- | --- |
| **Follow file** | Keeps the editor on the driver's file. Opening another file turns it off. |
| **Follow scroll** | On by default. Keeps the driver's caret — or the next edit's outlined target — in view. See below. |
| **Open file…** (<kbd>⌘</kbd>+<kbd>P</kbd>, <kbd>Ctrl</kbd>+<kbd>P</kbd> elsewhere) | Opens the [file explorer](#the-file-explorer) with its search focused. |
| **Find in file** (<kbd>⌘</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>F</kbd> elsewhere) | Opens CodeMirror's find bar at the top of the editor, read-only or at the wheel. <kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> for the next / previous match; <kbd>Esc</kbd> closes it and gives the focus back to the ask box (at the wheel, to the editor). <kbd>Esc</kbd> in the read-only editor does too. |
| **Sessions** | Lists your other sessions (with their status), **All sessions** and **New session**. |

**How Follow scroll behaves:**

- You can scroll the editor by hand at any time. That doesn't turn Follow scroll off: the driver's next move (an edit, the caret) scrolls back to it.
- Only the button turns it off. Then nothing scrolls the editor for you until you turn it back on, which jumps to where the driver is.
- **While paused, nothing ever scrolls the editor**: not a seek (the timeline, a chapter, the Changes pane, ↺, <kbd>Option</kbd>+<kbd>←</kbd>/<kbd>→</kbd>), not a replayed frame. A file that comes into view then keeps where you left it (or starts at the top).

Follow file and Follow scroll are this tab's own (remembered in this browser), not [global settings](#settings).

## The ask box

![The ask box: chips above a taller text box](screenshots/17-ask-box.png)

The ask box is the control. You can always just type.

- **It grows with what you type**, from 3 to 8 lines. [Selection chips](#selection-chips) sit on their own row above it; the Send button is on its right.
- **The first keystroke pauses** the driver's typing and speech.
- **Enter** sends your words, and always resumes. **Shift+Enter** starts a new line.
- **Clearing the box** resumes without sending.
- **It keeps the focus.** Clicking the editor or the player gives the focus back to it.
- **Talking instead of typing:** use your system's dictation (macOS Dictation, Windows voice typing) or any dictation tool that types into the focused box. It pauses the driver just like typing does; press Enter to send.

What your words do depends on what the driver is doing:

| Driver is… | Your words… |
| --- | --- |
| Typing, speaking or running a command | Interrupt it. The code typed so far is kept and saved, and the command is killed. The driver gets your words, plus exactly what was applied and how to finish. It answers you, then finishes the edit or adjusts it. |
| Waiting on its question (`ask_navigator`) | Are the answer. |
| Thinking | Are queued and delivered before its next step. |
| Idle | Start a new turn. |

## What's said: a card in the middle

What's being said shows in **one card in the middle of the editor**, in the thinking card's style (a little translucent, so the code shows through), with an icon that says who:

- **The driver's sentence:** a speaker icon and **Speaking**, white, at most three lines. It shows even when you've muted the voice.
- **Your last message:** a person icon and **You**, in blue, until the driver speaks again.

**One card at a time:** the driver's question first, then its sentence, then your message, then the thinking card. The exception: your message while it thinks rides on the thinking card, as a small quoted line above its label (`You: “…”`). Rewinds and replays show the same.

**The line being typed is never under the card.** While the driver types, Follow scroll keeps its caret just above it (an 8 px gap), or below it when there's no room above. The card doesn't dim the editor.

### The driver's question

![The agent needs your input](screenshots/22-long-question.png)

- It's a card in the middle of the editor too, like the thinking card: white text in the same font, a yellow border and a raised-hand icon ("Needs your input").
- It stays up until you answer.
- It's never cut: a long question wraps, and past about 40% of the editor's height it scrolls on its own.
- **Copy** copies it. The driver is told to put the exact command in the question when it needs you to run one.

### Tool chips

At the bottom of the editor:

- a command, e.g. `▶ node fizzbuzz.js → exit 0` (click it to open the Tools pane);
- `changed a.js, b.js` when a command changed files — each one is also a step on the timeline (see [Safety](safety.md#the-command-guard));
- a backend's own tool (web, MCP, a sub-agent) with its arguments and, once back, its result.

The editor scrolls so the driver's caret is never hidden behind the chips.

## Thinking

![The thinking card](screenshots/16-thinking.png)

While the model is working out its next step, the editor dims and a card in the middle says so:

- **Thinking… 0:07**, and what it did last (`after: node --test → exit 0`).
- For backends that stream a reasoning summary (Copilot, Claude), that summary **in full**. It wraps, and scrolls when very long. It's only shown, never read aloud or subtitled.
- A thin shimmer runs along the top of the editor.
- After 20 s the card adds "Still working — type to steer".
- It shows after a moment of thinking, so quick steps don't flash it.
- Your message, sent while it thinks, shows on it as a small quoted line (`You: “…”`).

**Waiting on a tool** shows the same card, saying what on and since when:

- **Running a command… 0:12**, **Reading a file…**, **Searching…** (a grep, a glob, the web), **Fetching a page…**, **Calling a tool…** (MCP), **Running a sub-agent…**, and **Waiting for a tool…** otherwise.
- Underneath, in smaller, dimmer monospace: what it runs, reads or asks (`node --test`, `fizzbuzz.js`, a URL, a query).
- It has the same delay. It doesn't show while the driver types or speaks, while it waits for your answer (the question has its own card), while you look back, or while you're at the wheel.

## The player

![Rewound into an edit](screenshots/03-rewound-timeline.png)

The player is a DVR on the driver's live stream. Every frame the browser receives is recorded on a timeline: each sentence, every typing chunk, each edit's card and countdown, each save, each command's start, output and exit, and your messages and the driver's questions.

Recording happens in memory, so a reload starts an empty timeline (the chat history is restored from the server).

### Controls

- **Play / Pause.** Typing in the ask box pauses too.
- **↺ Start of this edit** goes back to the start of the current edit's chapter (its card). Pressed twice within about 1.5 s, it goes to the edit before.
- **⏭ Next edit** jumps to the next edit's chapter; past the last one, to live.
- **Live:** `● live 1:23` at the live edge. Behind it: **`0:12 behind · Back to live`**.
- **The timeline:** chapter segments filled up to the playhead, plus command (green) and your-message (yellow) markers. Click anywhere to jump there; seeking keeps playing (or paused) as it was. Playing catches up with live and stops there.
- **Status label:** e.g. `1× · Speaking`, `1.25× · Replaying`, `2× · Typing · subtitles only` or `Paused`.

Reverse playback and the fast-rewind / fast-forward buttons are gone: you re-watch an edit or jump to a moment instead.

### Speed

![Away from 1×: Back to 1×, voice off](screenshots/24-speed.png)

**− 1× +** steps through 0.5×, 0.75×, 1×, 1.25×, 1.5×, 2×, 3×, 4×, 6×, 8×, 12× and 16×.

- **It applies to replaying the past and to the live driver.** At 2× it types twice as fast and its pauses are half as long (at 16×, a 1.2 s pause between edits is 75 ms).
- However fast, typing goes out in chunks of at least one 30 ms tick (several lines at once at high speeds), so neither the page nor the server is flooded.
- **1× is the base typing speed** set in Settings.
- **The voice speaks only at 1×.** At every other speed (0.5×, 0.75×, 1.25× and up) you get **subtitles only**, and the driver paces by reading time. Leaving 1× silences what's being said (or queued) at once.
- Away from 1×, a **1×** button next to the speed brings it back (<kbd>Option</kbd>+<kbd>0</kbd>, "Back to 1×" in the Shortcuts pane), and a **"Voice off · 1× only"** note says why it's quiet. The speed's tooltip says so too.

### While you're behind live

- The editor shows the files as they were then, and follows the file being changed at that moment.
- Rewinding is **view-only**: files on disk are always "now".
- **The driver waits.** Nothing it does takes effect until you're back at live (see [Safety](safety.md#rewinding-holds-the-driver)).

## Keyboard shortcuts

![Keyboard shortcuts, rebindable](screenshots/23-shortcuts.png)

These work with the app focused, even with text in the ask box.

| Keys | Action |
| --- | --- |
| <kbd>Option</kbd>+<kbd>Space</kbd> | Play / pause |
| <kbd>Option</kbd>+<kbd>−</kbd> / <kbd>Option</kbd>+<kbd>=</kbd> | Slower / faster (0.5× … 16×) |
| <kbd>Option</kbd>+<kbd>←</kbd> | Start of this edit (twice: the edit before) |
| <kbd>Option</kbd>+<kbd>→</kbd> | Next edit |
| <kbd>Option</kbd>+<kbd>L</kbd> | Back to live |
| <kbd>Option</kbd>+<kbd>0</kbd> | Back to 1× (the voice plays only at 1×) |
| <kbd>Option</kbd>+<kbd>↓</kbd> / <kbd>Option</kbd>+<kbd>↑</kbd> | Next / previous change in the file |
| <kbd>Option</kbd>+<kbd>H</kbd> | Take the wheel (take it now while handing over; hand it back) |
| <kbd>⌘</kbd>+<kbd>Enter</kbd> (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>) | At the wheel: hand back, with the ask box's text as the note |
| <kbd>⌘</kbd>+<kbd>P</kbd> (<kbd>Ctrl</kbd>+<kbd>P</kbd>) | Open the file explorer (its search focused) |
| <kbd>⌘</kbd>+<kbd>F</kbd> (<kbd>Ctrl</kbd>+<kbd>F</kbd>) | Find in file |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>F</kbd> / <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>S</kbd> | Follow file / Follow scroll |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>M</kbd> | Change marks: marks → inline diff → off |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>B</kbd> | Changes since: session → your last message → this edit |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>V</kbd> | Mute / unmute the voice |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>D</kbd> / <kbd>T</kbd> / <kbd>R</kbd> / <kbd>O</kbd> | The Changes / Chat / Tools / Boards pane (again: close it) |
| <kbd>Option</kbd>+<kbd>,</kbd> / <kbd>Option</kbd>+<kbd>/</kbd> | The Settings / Shortcuts pane (again: close it) |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>K</kbd> | Remove the last selection chip |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>A</kbd> / <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>W</kbd> | Focus the ask box / the editor |

Notes:

- Use <kbd>Alt</kbd> instead of <kbd>Option</kbd> on Windows and Linux. Labels read ⇧⌥F on a Mac, Alt+Shift+F elsewhere.
- These keys take precedence over the ask box's word jumps.
- They are matched on the physical key, because Option changes the typed character on macOS.
- The player keys are Option+key and the rest Shift+Option+letter — the same keys as the Workstreams tile, where the app's own Option+letter keys stay free.
- The defaults avoid Option+E / N / U / I / ` (accents), Option+1 (¡) and Shift+Option+/ (¿) on a Spanish keyboard.
- Next / previous change repeat when held; other held keys don't.
- **At the wheel**, the player's keys (play, speed, edits, live, next / previous change) are the editor's; the others still work.
- Every button's tooltip shows its current key.

### Rebinding

Open the **Shortcuts** pane (the keyboard icon on the rail, <kbd>Option</kbd>+<kbd>/</kbd>):

1. Press **Change**, then the new combo (with Option, ⌘ or Ctrl). <kbd>Esc</kbd> cancels.
2. A combo another action had moves to this one (the other is left unbound).
3. **Reset all** brings back the defaults.

The keys are a [global setting](#settings): only your changes are stored (`shortcuts` in `~/.kaksin/settings.json`), and every session and tab uses them.

## Asking about the moment you're looking at

Send a message while you're rewound, and it carries what you were looking at: the file, the visible lines, how long ago that was, and that version of the file. Then playback jumps to live, where the answer arrives.

## Selection chips

![Selection chips](screenshots/04-selection-chips.png)

- **Select code** in the editor and a chip `file:L–L` appears on the row above the ask box. When you're rewound, it reads `file:L–L (N ago)`.
- **Each new selection adds a chip**, from any file. ✕ removes one, and clicking without selecting keeps them.
- **A chip keeps the text as it was when you selected it**, even if the driver changes those lines later.
- **Sending consumes the chips:** the driver receives each one's file, lines and exact text.
- **Selecting never pauses** the driver.

The context reaches the driver as a structured block after your words:

```text
why is this here?

[Navigator context]
They were looking at fizzbuzz.js, lines 1–6, as it was 0:07 ago (it has changed since). That version of the file:
<<<VIEWING fizzbuzz.js
…
VIEWING>>>
They selected fizzbuzz.js line 4:
<<<SELECTION fizzbuzz.js:4
    if (i % 15 === 0) out.push("FizzBuzz");
SELECTION>>>
```

## Panes

| Pane | What it holds |
| --- | --- |
| **Changes** | The edits in time order, or grouped by file ([above](#chapters-and-the-changes-pane)). |
| **Files** | The [file explorer](#the-file-explorer). |
| **Boards** | The workspace's [design boards](design-boards.md): New board, open, rename, delete. |
| **Chat** | The full transcript, including warnings. |
| **Tools** | The terminal output, and every tool call with its result. |
| **Settings** | The [global settings](#settings), the voice lab and the driver. |
| **Shortcuts** | Every action with its key, and **Change** to rebind it ([above](#rebinding)). |

**Layout:** one pane opens at a time and pushes the editor narrower. It overlays the editor in windows narrower than 760 px. The open pane (or none) is remembered across reloads.

| Tools pane (terminal + tool calls) | Settings pane |
| --- | --- |
| ![Tools pane](screenshots/06-pane-tools.png) | ![Settings pane](screenshots/07-pane-settings.png) |

## The file explorer

![The file explorer](screenshots/28-explorer.png)

The **Files** pane: the folder icon on the rail, closed until you open it. <kbd>⌘</kbd>+<kbd>P</kbd> / <kbd>Ctrl</kbd>+<kbd>P</kbd> or the header's **Open file…** open it with the search focused.

- **A tree of the workspace:** folders first, then files, alphabetically.
  - Folders are closed, except the ones on the way to the file the editor shows, which is highlighted. Click a folder to open or close it.
  - It follows the same rules as the command snapshots: no build output or vendored folders, nothing `.gitignore` ignores.
  - It refreshes as files change (the driver's edits, commands, deletes), and it also lists the driver's files before they exist on disk.
- **Recent** files on top (with nothing searched): the files you opened and the ones the agent worked on (edited, created, typed), newest first, at most 8, deleted ones dropped. They're the session's own, stored with it.
- **Search:** type to filter by name or path; only the matches show, their folders open.
  - <kbd>↑</kbd>/<kbd>↓</kbd> move through them.
  - <kbd>Enter</kbd> opens the selected one (the first, to begin with).
  - <kbd>Esc</kbd> clears the search, and once it's empty gives the focus back to the ask box.
- **Opening a file** shows it read-only (Follow file turns off; it's back on with its button). At the wheel, it opens it for editing, and the search offers **Create &lt;path&gt;**.

## Voices

![The voice lab](screenshots/18-voice-lab.png)

Kaksin speaks with the browser's own voices (the Web Speech API). Their quality varies a lot, so the voice list puts the best first and labels them: **Premium**, then **Enhanced**, then the others. They're matched by name, like "Ava (Premium)", or by the voice's id, like `com.apple.voice.premium.en-US.Evan`. Your choice is remembered.

- **The voice lab** (Settings → Voice lab) plays a sample sentence — edit it — at a rate you pick, in any voice. **Play** to listen, **Use** to choose it.
  - A sample holds the driver until it ends (or you press Stop sample).
  - A blank sample plays nothing and holds nothing.
- **The chosen voice speaks everything.** Every sentence, live or replayed after a rewind, is looked up in the browser's current voice list, so it never falls back to the default voice (Chrome replaces its voice objects when the list changes).
  If the browser hasn't listed its voices yet when the first sentence comes, that sentence waits for them (a second at most).
- **On macOS, use Chrome for the best voices.** macOS's Premium and Enhanced voices are much more natural than the defaults, but **Safari doesn't offer them to web pages**: WebKit lists only the compact voices, while Chrome lists "Ava (Premium)", "Jamie (Premium)" and the like.
- **To get Premium voices:** System Settings → Accessibility → Spoken Content → System voice → **Manage Voices…**, then download a few (for example Ava, Zoe, Evan, Nathan or Jamie, Premium). Reload Kaksin afterwards. Chrome also offers its own online "Google" voices.
- **No speech synthesis?** A browser without it shows a banner, and you get subtitles only.

## Settings

The Settings panel is **one global record**, for every session and every tab.

**What's in it** (nothing else):

- voice (Premium and Enhanced voices first; novelty voices filtered out), the **voice lab**, and the speech rate (0.7–1.6);
- mute;
- the base typing speed;
- **pause between edits**, **pause between changes** and **narrate before typing** ([pacing](#pacing-settings));
- the **command time limit** (10–1800 s, default 120; see [Safety](safety.md#commands-and-paths));
- the model new sessions start with;
- the recent workspaces;
- the [keyboard shortcuts](#keyboard-shortcuts).

The Settings pane also shows the **driver** (the same Agent step as the start screen), the model (both apply to the next session) and the workspace path.

**What's not in it:**

- Follow file, Follow scroll, the open pane and the change marks' view and baseline are each tab's own (remembered in this browser).
- The player's speed is each session's own (its tabs share one driver, so they share its speed).
- None of these is saved to the settings file or synced to other sessions (older files that have them are read without them).

**How it syncs and where it's kept:**

- Change a setting anywhere and every open tab — of any session, and the home — updates at once. New sessions and stored ones use it.
- It's kept in `~/.kaksin/settings.json` (`0600`, written atomically).
- The first time, it starts from the most recently used session's settings. A browser's own older choices (it keeps a copy in its storage, as a cache) fill in what the server doesn't have yet.
- Scripts can read it with `GET /api/settings` and change it with `POST /api/settings` (JSON; `{"reset": true}` for the defaults), with the local token.

## The backend's own tools

Every backend uses Kaksin's tools. The Copilot and Claude backends also come with tools of their own; Kaksin lets the driver use them, and keeps everything visible and replayable.

| Kind | Copilot | Claude |
| --- | --- | --- |
| Web, MCP, sub-agents | `web_fetch`, `web_search`, `task`, any MCP tools | `WebFetch`, `WebSearch`, `Task` / `Agent` |
| File editors | `edit`, `create`, `apply_patch` | `Edit`, `Write`, `MultiEdit` |
| Shell | `bash` | `Bash` |

**Web, MCP and sub-agents:**

- Each starts only at live (while you're paused or rewound it waits).
- The thinking card says what it's doing ("Searching the web…", "Fetching https://…", "Calling github/get_me…", "Running a sub-agent…").
- It's a **step on the timeline**: a chip with its arguments and, once back, its result (capped), and a marker you can jump to.

**Its file editors:**

- The backend never writes the file itself. Kaksin takes the change and **types it in the shared editor**, like `type_code` — the card, only what differs typed, marks, rewind — with the same path safety.
- Then it tells the backend "Applied in the navigator's shared editor (typed live)… do not retry".
- A file that changed since the backend read it isn't overwritten.
- A deletion (Copilot's `apply_patch`) goes the [`delete_file`](safety.md#deleting-files-delete_file) way.

**Its shell:**

- A real shell, but it starts only at live and **runs in the open**: its output streams into the terminal (Copilot live; Claude when it finishes), and Stop aborts it.
- Kaksin snapshots the workspace first (the text of small files, capped). Afterwards it shows **each file it changed as a step** of its own ("Changed by \`…\`", with marks and rewind).
- `run_command` keeps its guard; this shell doesn't refuse writes, it shows them.

**At the wheel** none of them run (they wait, like everything else).

The OpenAI Agents SDK and the LLM API mode have no tools of their own: they keep Kaksin's set.
