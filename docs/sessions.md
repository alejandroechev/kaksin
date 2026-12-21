# Sessions

Every pairing session is saved, several can run at once, and each one can be resumed later. This page also covers choosing the workspace a session works in.

[← Back to README](../README.md)

## Contents

- [The sessions home](#the-sessions-home)
- [Each session has its own page](#each-session-has-its-own-page)
- [Several at once](#several-at-once)
- [Resuming](#resuming)
- [Where sessions are stored](#where-sessions-are-stored)
- [Choosing the workspace](#choosing-the-workspace)

## The sessions home

![The sessions home](screenshots/10-sessions-home.png)

The first screen once you have sessions (`/`). Each session shows:

- its title, workspace (and its worktree's branch), driver and model;
- a status badge: **Running**, **Waiting for you** (the driver asked something), **Idle**, or **Ended** (its driver isn't live; it comes back when you speak to it);
- its last activity.

| Action | What it does |
| --- | --- |
| **Resume** | Opens it in this tab. |
| **Open in new tab** | Opens it in another tab. |
| **Rename** | Edits the title in place (it starts as the task's first line). |
| **End** | Closes a live driver, freeing a slot. It resumes later. |
| **Delete** | Asks first, then removes the session — never its workspace files. |
| **New session** | Leads to the start screen and the [Agent step](agents.md#the-first-run). |

With more than 8 sessions, a search box filters them by title, folder, driver or model.

## Each session has its own page

- Each session lives at `/s/<id>`, so you can bookmark it, reload it, or open several in different tabs.
- The browser tab's title shows the session and its status (a ● when it's waiting for you).
- The **Sessions** menu in the file header lists your other sessions with their status, plus **All sessions** and **New session**.

## Several at once

- **Isolated.** Each session has its own driver, transcript, files and player. Typing in one session's ask box, or rewinding it, holds only that session's driver; the others keep going.
- **Running without a tab.** A session keeps running when no tab shows it (it's never held by a tab that left). Open it again to catch up: Chat has everything, and the live file is shown as it is now.
- **Only the tab you're looking at speaks.** When two sessions talk at once, the focused, visible tab speaks. The others show subtitles only (and their drivers pace by reading time). Switching tabs hands the voice over.
- **At most 4 sessions have a live driver** (`KAKSIN_MAX_RUNNING`). Starting or resuming another ends the idle one with the oldest activity (it resumes when used again). If all are busy, you get a message asking you to end one on the home or wait.

## Resuming

Open a saved session (for example after restarting Kaksin) and these come back:

- its **Chat transcript**;
- its **files** (its file in the editor, the others in Open file…);
- its **settings**.

A small "Resumed — earlier history is in Chat" note shows. The rewind timeline starts empty (it's in memory only, as before).

The driver is re-created when you next speak, and continues the same conversation:

| Driver | How it resumes |
| --- | --- |
| GitHub Copilot | The Copilot SDK resumes its session by id (`resumeSession`), with the driver rules and Kaksin's tools re-supplied. |
| Claude Agent SDK | Claude Code resumes its session by id (`resume`); Claude Code keeps sessions in its config folder (`~/.claude/projects`, or `CLAUDE_CONFIG_DIR`). |
| OpenAI Agents SDK | Kaksin stores the conversation history and passes it back. |
| LLM API | Kaksin stores the conversation (including providers' own content, such as Gemini's thought signatures) and sends it again. |
| Scripted demo | It continues with replies (the script doesn't restart). |

- **A tool call that was cut off** (by Stop, or by quitting mid-step) is answered `ABORTED`, so the conversation stays valid.
- **If a driver can't resume** — its session expired or was deleted, the stored history was too large, or the backend changed — Kaksin starts a fresh one. It gives it a compact summary of the transcript and the workspace's files with your next message, and says so in Chat.

## Where sessions are stored

Each session is `~/.kaksin/sessions/<id>.json` (folder `0700`, files `0600`, written atomically). It holds:

- title and timestamps;
- workspace path;
- driver (SDK, provider, model — never an API key);
- task;
- the transcript (last 1,000 entries);
- the files being worked on;
- status;
- the settings as they were (the settings themselves are [global](guide.md#settings));
- the resume handle (a session id, or the conversation history, up to 4 MB);
- if Kaksin stopped while you were at the wheel, the summary the agent hears when it resumes.

Unreadable files are skipped with a warning.

**Privacy:** transcripts — including what you said and the code discussed — are stored locally in plain text, readable only by your user.

- Delete a session from the home (or delete its file) to remove it.
- Delete `~/.kaksin/sessions` to remove them all.

## Choosing the workspace

![Browse…: the folders, git repositories marked](screenshots/25-workspace-browse.png)

The start screen's **Workspace folder** offers several ways to pick one:

- **Leave it empty** for a new folder under `~/KaksinWorkspace` (or `KAKSIN_WORKSPACE_ROOT`). The quick path: open, type the task, Start.
- **Type a path** (absolute, or `~/…`).
- **Recent:** one of the last 8 workspaces (a [global setting](guide.md#settings)).
- **Browse…:** the folders on this computer, starting next to the last workspace you used (else your home folder), with git repositories marked by a branch icon. Go into one, **↑** up, then **Use this folder**.
- **New folder…** makes a folder where you're browsing, optionally **Initialize a git repository** (`git init`, no commit), and selects it.

### Work in a new git worktree

![A new git worktree](screenshots/26-workspace-worktree.png)

Shown when the folder is a repository's top folder with at least one commit. All fields are editable:

| Field | Default |
| --- | --- |
| **New branch** | `kaksin/<the task, slugified>`, made unique |
| **From** (the base) | the current branch |
| **Worktree folder** | next to the repository: `<parent>/<repo>.worktrees/<branch>` |

- Start runs `git worktree add -b <branch> <folder> <base>`, and the session works there. The sessions list and the session show the branch.
- **Errors** — an existing branch or folder, an unknown base, an invalid branch name, or a repository with no commits — show on the start screen, and nothing is left behind. A session that then can't start removes its worktree and branch.

### Path safety

- Paths are absolute and normalized, never inside a `.git` folder.
- New folder names can't contain `/`, `\` or be `..`.
- git runs without a shell (`execFile`) and with a timeout.
- The folder API (`GET /api/fs/list?path=`, `POST /api/fs/mkdir`, `GET /api/fs/worktree?path=&task=`) needs the local token and this page's origin, like the other APIs.
