> ⭐ **Multi-agent is now the default.** Run several Claude sessions side by side with an Agent inbox and groups for your terminals. **Prefer the single Pending Changes panel?** Open **Settings → Terminus → Experience** and choose **Classic** (or click **Switch to Classic** in the "What's new" popup shown once after you update). [How to switch](#choose-your-experience) · [See what it does](#multi-agent-experience).

# Terminus

<p align="center">
  <a href="https://github.com/NoteNerdOfficial/terminus/commits/main"><img src="https://img.shields.io/github/last-commit/NoteNerdOfficial/terminus?style=flat-square" alt="last commit"></a>
  <a href="https://github.com/NoteNerdOfficial/terminus/releases/latest"><img src="https://img.shields.io/github/v/release/NoteNerdOfficial/terminus?style=flat-square&label=release" alt="release"></a>
  <a href="https://obsidian.md/plugins?id=terminus"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&logo=obsidian&color=7C3AED&label=downloads&query=%24%5B%22terminus%22%5D.downloads&url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json" alt="Obsidian downloads"></a>
  <a href="https://buymeacoffee.com/notenerd"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=flat-square&logo=buymeacoffee&logoColor=black" alt="Buy me a coffee"></a>
</p>

A real terminal inside Obsidian that never lets you lose the thread on what [Claude Code](https://claude.com/product/claude-code) just did. You type `claude` (or anything else) exactly like you would in any other terminal, with nothing wrapped or intercepted, and Claude keeps working through a whole multi-file turn uninterrupted. Two things happen because of that:

- **A command fails, and you don't leave the terminal to deal with it.** A small badge appears right next to the failed command. Click it and Claude explains what happened and proposes a fix, using the surrounding command history for context. No copying an error into a separate chat window and pasting the context back and forth by hand.
- **Claude finishes editing, and nothing is a mystery.** Every file it edits shows up in one Pending Changes panel, or on its session's card in Multi-agent (what changed, where, and by how much), with a real line-numbered diff per file and Accept / Reject / Open right there. No more hunting for "where did that change happen"; even editor plugins built specifically for opening code in Obsidian don't show you a diff, and Terminus does.

Edits land on disk immediately; you review what changed afterwards, with the option to revert.

Terminus opens in the **Multi-agent experience**: an Agent inbox with a card per Claude session, and groups to keep related terminals together. Prefer one Pending Changes panel? You can switch to Classic any time. See [Choose your experience](#choose-your-experience).

<p align="center">
  <img src="screenshots/multi-agent-new.png" alt="New: the Multi-agent experience, with groups on the left and the Agent inbox on the right" width="900">
</p>

<p align="center">
  <img src="screenshots/multi-agent-demo.gif" alt="Real Claude sessions running in separate groups: one finishes with two subagents and changes to review, another needs permission, and Next jumps straight to it" width="900">
</p>

*Real Claude sessions running side by side. Groups on the left show who is working and who needs you; the Agent inbox lists what each changed, down to its subagents. When a session needs permission, **Next** jumps straight to it.*

<p align="center">
  <img src="screenshots/prefer-classic.png" alt="Prefer Classic? Switch any time in Settings, Terminus, Experience" width="900">
</p>

### New: comment on pages and notes, and a browser Claude drives

<p align="center">
  <a href="#review-pages-with-claude"><img src="screenshots/cover-review.png" alt="Click to comment: in the Terminus browser, a Change, Question or Keep comment on a page element, Claude's answer beside it, and pins that stay on the element" width="900"></a>
</p>

<p align="center">
  <a href="#review-notes-with-claude"><img src="screenshots/cover-notes.png" alt="Mark up any note: a comment type picked on selected text, a kept line with a lock, and queued comments sent to a session together" width="900"></a>
</p>

<p align="center">
  <a href="#agent-browser"><img src="screenshots/cover-browser.png" alt="A browser Claude drives: the agent browser with the strip naming the session driving it, a sign-up form it filled in, and its companion finding the result it waited for" width="900"></a>
</p>

## Contents

- [Choose your experience](#choose-your-experience): Classic or Multi-agent, and how to switch
- [Both experiences](#both-experiences)
  - [Terminal](#terminal)
  - [Terminal help for beginners](#terminal-help-for-beginners)
  - [Notifications](#notifications)
- [Classic experience](#classic-experience)
  - [Claude Code review workflow](#claude-code-review-workflow)
- [Multi-agent experience](#multi-agent-experience)
  - [Groups (left sidebar)](#groups-left-sidebar)
  - [Group files: what Claude is working on](#group-files-what-claude-is-working-on)
  - [Agent inbox (right sidebar)](#agent-inbox-right-sidebar)
  - [Session logs](#session-logs)
  - [Agent control](#agent-control)
  - [Agent browser](#agent-browser)
  - [Review pages with Claude](#review-pages-with-claude)
  - [Review notes with Claude](#review-notes-with-claude)
- [Commands](#commands)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Development](#development)
- [Layout](#layout)
- [License](#license)

## Choose your experience

Terminus has two experiences. They share the same terminal, the same hooks and the same pending changes; they differ in how you keep track of Claude's work.

| | **Classic** | **Multi-agent** |
| --- | --- | --- |
| Best for | One Claude session at a time, or a few you watch yourself | Several Claude sessions running side by side |
| Where you review | One **Pending Changes** panel, grouped by terminal | An **Agent inbox** with a card per session, and **groups** for your terminals |
| Organising terminals | Tabs, names and colours | Groups, snooze and settle, a "go to" picker, forking and sending tasks between sessions |
| Talking to a running session | Type in its terminal | A steer / queue box on each card |
| Default | Opt in | Yes (new installs and updates) |

**To switch:** open **Settings → Terminus → Experience** and pick **Classic** or **Multi-agent**. Switching is instant and reversible: terminals, pending changes and every other setting carry over, and each experience keeps its own review settings.

**Updating from an earlier version?** If you hadn't chosen an experience yet, Terminus moves you to Multi-agent once and shows a "What's new" popup with a short demo, a **Read the guide** button (opens the in-app guide at the Multi-agent section) and a **Switch to Classic** button. If you had already declined Multi-agent or picked Classic yourself, nothing changes.

The update that adds [notifications](#notifications) and [agent control](#agent-control) shows its own "What's new" popup once, with an **Open settings** button that goes straight to them. It waits for a later start if another popup is already showing, and a new install doesn't see it.

![The Experience setting in Settings → Terminus, set to Multi-agent](screenshots/settings-experience.png)

## Both experiences

### Terminal

- **A real PTY-backed terminal.** Full interactive shell (zsh/bash), not a fake console. Run anything, not just `claude`.
- **Multiple concurrent terminals.** Open as many as you want; each runs its own session, defaulting to a numbered label ("Terminus 1", "Terminus 2", ...).
- **Rename and color-code terminals.** A pencil and palette icon in each terminal's own header let you give it a custom name and a color tag. Both show on the terminal's native tab, carry through into its Pending Changes group so you can tell at a glance which session made which edits, and survive an Obsidian restart (or a "Rescue closed terminal", below).
- **Choose where a new terminal opens.** Clicking the ribbon icon shows a quick menu: new tab, split right, split down, or new window. Set a fixed default in Settings to skip the menu entirely, or use the "Open in new tab" / "Open in split right" / "Open in split down" / "Open in new window" commands to go straight to a placement (each can take its own hotkey).
- **Clickable paths and URLs.** `Cmd/Ctrl` + click a file path or link in terminal output to open it. Files in your vault open in a new tab — notes as notes, and anything else in whichever editor has claimed that extension — with a trailing `:42` (the form compilers, linters and Claude all print) landing on that line; URLs open in your browser; anything Obsidian can't open at all, including dot-files and paths outside the vault, goes to your system's default app. Paths are checked against disk before being linkified, so prose and version numbers don't turn into false links. The forms Claude uses for vault notes work too: paths with spaces (`Meetings/Weekly sync.md`), paths from the vault root when the shell is in a subfolder, `[[wikilinks]]` (a `#Heading` opens there), `@` mentions, markdown link targets and `file://` URLs, each only when it names a real file. Links a program prints as hyperlinks follow the same rule instead of opening a confirm dialog.
- **Drag-and-drop path insertion.** Drag a note from Obsidian's file explorer, or a file from Finder/Explorer, onto a terminal to insert its absolute path into the input line (quoted if it has spaces), unexecuted.
- **Wiki-link autocomplete.** Type `[[` in a terminal to fuzzy-search your vault's notes and insert one as a wiki-link, a vault-relative path, or an absolute path, configurable in Settings.
- **Scrollback and working-directory persistence.** Closing and reopening Obsidian restores what was on screen (clearly marked as a previous session) and resumes each shell in the same directory you left it in, not the vault root.
- **Rescue closed terminals.** Closed a tab by accident? The "Rescue closed terminal" command brings back its transcript, working directory, name, and color from a 10-entry buffer.
- **Startup command.** Optionally run a fixed command (e.g. `claude`) automatically in every new terminal once its shell is ready.
- **Deep appearance settings.** Font size and family, cursor style and blink, scrollback size, and a customizable ribbon icon, plus a terminal color theme that follows Obsidian's light/dark toggle automatically. Font size also has its own increase/decrease/reset commands, which apply live to every open terminal.

### Terminal help for beginners

- **Shell integration** (zsh and bash) tracks every command's boundaries and exit code, without modifying your actual `.zshrc`/`.bashrc`.
- **Failure badges.** A small ⚠ appears next to any command that exits non-zero.
- **Explain this.** Click the badge for a plain-English explanation of what happened, from an isolated `claude -p` call with no file/tool access. Its result has a fixed spot above the action buttons and stays there regardless of what else you do in the popup. Both this and Suggest a fix see not just the failed command but a few commands run right before it too, so a failure that's really about an earlier step (e.g. a `git push` failing because nothing was committed yet) gets diagnosed with that context, not just the last line.
- **Suggest a fix.** Asks Claude for its single best corrective command with a one-sentence rationale, shown below the action buttons with its own Apply/Cancel. Apply types it into your terminal's input line, unexecuted, so you review, edit, or press Enter yourself. Clicking "Suggest a fix" again gets the next-best option instead of repeating itself. Claude never runs anything on its own here.

### Notifications

- **Know when a session needs you.** When Claude asks for permission or a decision, or finishes a turn, while you're looking at something else, Terminus tells you: as a notice inside Obsidian (the default) or as a system notification. Clicking it opens that terminal. Nothing is shown for the terminal you're already looking at, and a prompt you answer within a second never pops anything.
- **Seeing nothing with system notifications?** Your OS may have Obsidian's notifications switched off, which is the default on some Macs. Turn them on under **System Settings → Notifications → Obsidian** (macOS) or **Settings → System → Notifications** (Windows), then use the test button.
- **Choose what you hear about.** Needs-input and finished can be turned on and off separately, and an optional ding sounds twice when Claude needs you and once, softer, when it's done. **Settings → Terminus → Notifications** has a test button.
- **Any program can ask.** A command that prints the OSC 9 or OSC 777 notification sequence gets one too: `make test; printf '\e]9;Tests finished\a'`.

### Screenshots

| Command help: Explain / Suggest a fix |
| --- |
| ![Command help popup](screenshots/command-help.png) |

| Rename a terminal |
| --- |
| ![Rename terminal modal](screenshots/terminal-rename.png) |

| Color-code a terminal, with the tint carried to its native tab |
| --- |
| ![Terminal color picker](screenshots/terminal-color.png) |

## Classic experience

The single-panel experience. Every file Claude edits lands in one **Pending Changes** panel, grouped by terminal, where you accept or reject it after the fact. Edits land on disk immediately and nothing is blocked. (Multi-agent reviews through the same hooks and the same diff views; it just presents them per session in the inbox.)

### Screenshots

| Split Diff: per-hunk Accept/Reject |
| --- |
| ![Split Diff view](screenshots/diffpanel-splitdiff.png) |

### Claude Code review workflow

- **Non-blocking by design.** A `PreToolUse` hook records the pre-edit snapshot of every file Claude touches — through `Edit`/`Write`/`NotebookEdit` or through a shell command — but never blocks the write. Claude finishes its whole turn; you review afterward.
- **Live "Claude is editing X" chip.** A pulsing dot and the file currently being written, floating in the bottom-right of the terminal right by Claude's own input box, collapsing to a count once a turn touches more than one. It's up for the whole turn — including the stretches where Claude is thinking or running tools that aren't writes — because a `Stop` hook tells the plugin when the turn actually ends. The dot carries that terminal's own color, so it's clear which session is busy.
- **Blinking "needs attention" dot on the tab.** Lights up on a terminal's native tab the moment Claude needs permission to use a tool, or has gone idle waiting on you — the case a floating chip inside the pane can't help with, since you only see that if you're already looking at the right tab. Positioned to stay visible even when several tabs are open and the title text itself has truncated. Clears as soon as you focus that tab, or on its own once the turn ends.
- **Pending Changes panel.** A persistent sidebar panel, grouped by terminal (each group collapsible independently), showing every file changed with a line-numbered, word-level diff and a scroll minimap. Colors follow your vault's accent color rather than a fixed theme.
- **Comes to front automatically.** Once Claude finishes a burst of edits, the panel reveals itself (debounced across a whole multi-file turn, so it doesn't interrupt mid-turn or pop up once per file). Toggleable in Settings, with an adjustable delay.
- **Accept / Reject, per file or in bulk.** Accept is a no-op (the file's already correct); Reject reverts to the exact pre-edit content, or deletes the file if it was newly created. A global "Reject all" / "Keep all" covers everything; each terminal group also gets its own scoped (visually secondary) versions. Optionally require a confirmation before any bulk action, off by default since every one is already reversible via "Recently resolved".
- **Edits coalesce within a turn.** Multiple edits to the same file in one turn merge into a single row with one true revert point, instead of several overlapping ones.
- **Undo, even after Accept.** A "Recently resolved" list lets you reverse either outcome after the fact.
- **Persistent, searchable action log.** A lightweight on-disk history (filename, stats, outcome) that survives Obsidian restarts, independent of the short in-memory undo list.
- **Rendered markdown preview.** Toggle a pending change's diff view to see the note as it will actually render, not just raw markdown text.
- **Git-aware baseline.** For a vault under version control, an extra "vs git HEAD" diff view alongside the since-last-edit one (purely informational).
- **Backlink-breakage warnings.** Flags when an edit removes a heading or block that other notes reference via `[[Note#Heading]]` or `[[Note#^block]]`.
- **Inline in-editor diff.** Click "Open" on a pending change to open the file, with the diff marked up directly in the real note and Accept/Reject controls right there. The editor lands on the first changed hunk rather than the top of the file. "Open" always just opens: a file another plugin handles (a code editor for `.ts`, say) opens in that editor without the inline markup rather than being swapped for another view, and files Obsidian can't open at all — dot-files, paths outside the vault — go to your system's default app, the same as a `Cmd`-clicked path in the terminal.
- **Split Diff view, with per-hunk Accept/Reject.** Click "Split Diff" on a pending change for a dedicated side-by-side (old | new) view with its own Accept/Reject bar on every individual changed block, so you can keep some edits and revert others within the same file instead of an all-or-nothing per-file decision. Not available for `NotebookEdit` changes, since their diff is a display-only approximation of the real file content and can't be safely spliced.
- **Keyboard-driven review.** Accept/reject the oldest pending change without touching the panel.

## Multi-agent experience

Multi-agent is the default: it lets you run several Claude sessions side by side without losing track of them. If you would rather have Classic's single Pending Changes panel, [switch back](#choose-your-experience) in Settings → Terminus → Experience. The two share your terminals, pending changes and every other setting, and each keeps its own review settings.

### Screenshots

![Terminus with groups on the left and the Agent inbox on the right](screenshots/multi-agent-overview.png)

*Groups on the left, and the Agent inbox on the right following the selected group. The working session's changes hang under the lead and each subagent that made them.*

| Steer a running session, or queue messages for when its turn ends |
| --- |
| ![The Agent inbox with three queued messages that can be dragged, edited, steered or removed](screenshots/multi-agent-queue-steer.png) |

| Reorder, edit and steer queued messages |
| --- |
| <img src="screenshots/multi-agent-queue-steer.gif" alt="Dragging a queued message to reorder it, editing one in place, and steering one into the running turn" width="360"> |

| Fork a session into a new terminal |
| --- |
| ![A Claude session forked into a second terminal in the same group](screenshots/multi-agent-fork-session.png) |

| Send a task to a new terminal |
| --- |
| ![The send-a-task dialog](screenshots/multi-agent-send-task.png) |

| Snooze a group until later |
| --- |
| ![Snooze presets](screenshots/multi-agent-snooze.png) |

| Review a change hunk by hunk from the inbox |
| --- |
| ![Split diff opened from the Agent inbox](screenshots/multi-agent-split-diff.png) |

### Groups (left sidebar)

- **A group is one piece of work.** It holds the terminals for that task, plus its files (see [Group files](#group-files-what-claude-is-working-on)). Selecting a group shows only its terminals in the editor; the others keep running in the background. Terminals outside any group show in every group.
- **Named for you.** A group takes its name from what Claude is working on, then your folder or note, unless you type one. A coloured folder marks the group; each terminal keeps its own colour stripe, like its tab.
- **At a glance.** A group's row says what is happening in it (needs attention, N working, N to review, or when its last turn finished), with one status dot for the most urgent session. Click "N to review" to open the inbox at that terminal.
- **A main note.** One of a group's files, a note, can be its main note, starred in the list: it names the group. When a turn ends with the note `active`, Terminus suggests moving it to `review` (and back); it never changes the note on its own.
- **Settle or snooze.** *Settle* puts a finished group away on a Done shelf without closing its terminals; it comes back out by itself when a session in it starts working or needs you. *Snooze* hides a group until a time you pick; it comes back sooner if a session in it needs you or finishes a turn, marked "Woke". Neither is allowed while a session is waiting on a permission prompt.
- **Organise.** Drag terminals between groups, drag a group's row (or use Move up / Move down) to reorder, and ⌘/Ctrl-click terminals then "Group selected" to gather them.
- **Choose where a terminal opens.** + Terminal follows the Terminal placement setting, with the same menu as the ribbon icon (new tab, split right, split down, new window).
- **Go anywhere.** "Go to terminal or group…" is a fuzzy picker over every terminal and group, urgent ones first.

### Group files: what Claude is working on

The files in a Terminus group are the files its Claude sessions are told about: notes mostly, but any file in the vault can go in. Instead of starting every conversation with "look at x, y and z", put x, y and z in the group.

<p align="center">
  <img src="screenshots/multi-agent-group-notes.png" alt="A Terminus group's card in the sidebar: its terminals, then its Files, in Claude's context, with the main note starred, one file marked adding and one not open, and a line saying the change goes to Claude with the next message; below them the files Claude also opened, tagged read or edited, and an Ignored folder, kept out of Claude's context, with a count of the reads it refused" width="420">
</p>

- **Getting files into a group.** Open a file in a group's tab, drag files or folders from the file explorer onto the group's card, or right-click them in the file explorer: *Add to Terminus group*, or *Start Claude on these files* to make a new group with them and a Claude terminal ready to go.
- **Folders.** A folder in a group stands for everything in it: Claude is told the folder, one line however many files it holds, and reads what it needs. A file in it doesn't need adding on its own, and opening one in the group's tab doesn't add it.
- **Offered when you hand Claude a file.** Drag files onto a terminal running Claude, or pick a note with `[[`, and a small offer in the terminal's corner asks whether to add them to its Terminus group, or, for a terminal in no group, whether to start one with them. It never takes the keyboard from you, fades by itself, and asks about each file once per session. That session already has the file in its prompt, so only the group's other sessions are told about it.
- **What Claude is told.** When a session starts (a `/clear` or a resume included) it gets the list of the group's files, as paths it can read when they bear on your request; it isn't asked to read them all up front. After that, each message you send carries only what changed: files added, and files taken out. A file added or removed while Claude is working is marked *adding* or *removing* until your next message delivers it.
- **Long groups.** Files shows the first eight, with *Show all*; the main note and anything on its way to Claude always show. While you scroll through a long group, its name stays pinned at the top of the sidebar.
- **Closing a tab keeps the file.** A file whose tab is closed stays in the group, marked *not open*, and Claude still knows it. Only *Remove from Terminus group* (the × on its row, or the file menu) takes it out.
- **Seen in the file explorer.** A group's files get a dot in the group's colour.
- **Claude also opened.** Under the files, folded to one line with a count until you open it, the card lists files a session read or edited on its own, tagged *read* or *edited*, and the file explorer marks them with a hollow ring. They are never added for you: **+** adds one, ⊘ tells Claude to ignore it, × hides it.
- **Ignored.** Some files are the wrong context: an old spec, a design doc for another part of the project. *Tell Claude to ignore it* (⊘ on a row Claude opened, the menu on a group's file, or the file explorer's menu, for a file or a whole folder) lists it under *Ignored* at the foot of the card, and every session in the group is told not to read it or rely on what it says, with your next message and again whenever a session starts. *Stop ignoring* lets it back in. Where the two overlap, the closer one wins: a file added on its own inside an ignored folder is used, and a file ignored on its own inside a folder in the group stays ignored. If Claude goes to read an ignored file anyway, Terminus refuses the read and tells it why. That covers Claude's Read tool; Claude is only asked, not stopped, from looking inside the file another way (a search, or `cat` in a shell).
- **What ignoring can't undo.** A row tagged *already read* was read by a session before you ignored it, so it's still in that conversation; `/clear` in that terminal drops it. A small count beside a row is the reads Terminus turned away this session. The Ignored list folds to one line once nothing in it needs you.
- **Turn it off** under Settings → Terminus → *Tell Claude about a group's files*. The files stay in the group; Claude just isn't told.

### Agent inbox (right sidebar)

- **A card per Claude session**, sorted into Needs attention, Working and Finished, with what it is doing (or its closing message), how many turns it has taken and how long it has spent working on them, its git branch, and tokens, context use and an estimated cost from its transcript. That time is the turns added up, not the clock since the session started, so one left open over lunch doesn't claim four hours of work.
- **It follows the sidebar.** The inbox shows the selected group; sessions in other groups are listed in one line each under Elsewhere, and a line says how many of them need you. **Show all** lists everything.
- **Changes sit under whoever made them.** A session's pending changes are listed under the lead or the subagent that made them, with the subagent's task as its name and live timers. A long list over several folders groups under foldable folders.
- **Grouped by the request that caused them.** When a card's pending changes come from more than one turn, each turn gets a header with the prompt behind it and its own file count, so "7 files to review" becomes "this request changed four, that one changed three". Hover a header to read the whole prompt. A file edited in two turns is listed under the first, since that is the snapshot rejecting it would return the file to; a subagent's edits sit under the turn you actually asked for rather than one of their own.
- **Files Claude wrote through the shell.** Claude reaches for `cat > note.md <<'EOF'` as readily as for the `Write` tool, so the shell is a first-class path, not an afterthought. A `Bash` hook pair reads the files a command looks like it will write before it runs and again after, and whatever really changed is recorded as an ordinary row — same diff, same Split Diff, same Keep/Reject. A path it guesses wrong costs nothing: the content matches, so no row appears.
- **Files something else wrote for it.** A file written *indirectly* — by a script, a formatter, a package manager — never appears in the command, so there is nothing to snapshot ahead of time. When the folder is a git repository, Terminus compares `git status` across each turn to catch those. One that was clean when the turn began has an exact before-state, its content at `HEAD`, so it becomes a normal reviewable row too. The rest — a rename, binary content, a file that already had uncommitted changes — are listed by name and status with no diff, because there is nothing exact to revert to and a review list that is silently empty reads as "nothing happened". Turn it off under Settings → Detect shell changes.
- **Tell a running session something.** Each card has a box with three ways to deliver a message: *Steer* types it into the session's input line and presses Enter, and Claude folds it into the turn it is working on; *Queue* holds it until the turn ends; *Add to input* types it for you to review and send. Steering works mid-turn and is refused only while Claude waits on a prompt. Cmd/Ctrl+Enter does your default (Settings → Terminus → Default for messages to a running session) and Cmd/Ctrl+Shift+Enter does the other. Drafts survive re-renders.
- **A queue you can manage.** Queued messages are listed above the box in the order they will go. Drag to reorder, edit in place, remove, or promote one with *Steer* to send it now. When a turn ends, the next queued message is sent, one per turn, unless Claude is waiting on a prompt or the last turn failed (the card says why). The queue is saved with the terminal, so it survives a restart, and comes back paused with a *Resume* button.
- **Send a task to a new terminal.** Opens a new Claude session beside the sender with your prompt typed in, unsent. Its result shows on the sender's card, and one click types it back into the sender's input line.
- **Fork a session.** Starts a new terminal in the same group continuing from this session's conversation (`claude --resume <id> --fork-session`), named "(fork)". It is on a terminal's ⋯ button in the sidebar (or right-click the terminal there), and in a terminal tab's right-click menu.
- **Review feedback.** Comment on a hunk in Split Diff, queue comments per session, and type them into that session's input line between turns.
- **Quiet by default.** An inbox you already have open only comes forward after a meaningful burst of edits (three files or 50 lines), and never while you are rearranging it. Terminus never submits anything for you except when you press Steer (or send a queued message).

### Session logs

Off unless you turn it on. **Settings → Terminus → Log sessions to notes** makes Terminus write one note per Claude session into your vault (`Terminus/Sessions`, or wherever you point it), appending a section as each turn ends.

- **A section per turn**, with the prompt, the files that turn changed and by how much, how long it took, and anything it changed outside Claude's edit tools. Files inside the vault are wiki-linked, so a session joins your graph instead of sitting beside it.
- **A goal**, taken from the session's first prompt and shortened the same way a group's name is, so a list of sessions reads as a list of jobs rather than of timestamps. Link and tag markup is dropped from it, so a log never files itself under a note or a topic its prompt only mentioned.
- **A Bases view, dropped in beside the notes** the first time one is written: **Recent**, **Unfinished** (anything still running or left behind by a closed Obsidian) and **By branch**. It is an ordinary `.base` file — change it however you like, and if you delete it, it stays deleted; point the folder setting at a new folder and that one gets a view of its own. Needs Obsidian 1.9.10 or newer, where Bases is a core plugin; below that the notes are still written, just without the view.
- **Frontmatter a Bases view can read**: the session's goal, status, terminal, folder and branch, plus its turn and file totals once it ends.
- **Deterministic, and free.** Every line comes from a hook payload or a stored record. Nothing is summarised by a model, so there is no token cost, no waiting, and nothing that can describe a session wrongly.
- **Append-only.** A session cut short by a crash or a killed Obsidian keeps everything up to its last finished turn. The only rewrite is the frontmatter update when it ends.

It ships off because it is the only part of Terminus that writes your prompts to disk — the action log deliberately keeps filenames and statistics and nothing else. Prompts are recorded up to 2,000 characters.

### Agent control

Off unless you turn it on. **Settings → Terminus → Agent control → Let agents control Terminus** lets Claude, running in a Terminus terminal, drive Terminus itself. Terminus adds a skill to `.claude/skills/terminus` that teaches it a small command-line client, `$TERMINUS_CLI`, available in every Terminus terminal.

- **Terminals beside it.** Claude can open a terminal in its own group for a dev server, a watcher or a long test run, run commands in it, read its output, wait until a line like `ready in` appears, and close it again. You see everything it starts, and focus stays where you were.
- **Talking to other sessions.** It can message another Claude session in its group (queued until that session's turn ends, or typed into the running turn), wait for that session to finish, and read its full result. A message says which terminal it came from, so the other session can reply.
- **Delegating.** It can start a new Claude session on a task. When that session finishes, its result is queued back to the one that asked, which picks it up as soon as it's between turns. The task shows on the sender's card like one you sent yourself.
- **Telling you.** It can put a short status line on its inbox card while it works ("Running the full test suite…") and send you a notification.

**Delegating on its own.** By default Claude delegates only when you ask it to ("have another agent review this"). Turn on **Let agents delegate on their own**, also off by default, and Claude may start helpers itself when a task suits one:

- a long job that doesn't depend on what it's doing now, or one that needs a lot of reading
- a fresh-eyes review of something it made
- a list of independent tasks, such as the cards in a board's column
- two different versions for you to compare and pick from
- a sweeping change you may want to watch and stop partway, whose changes then get their own card
- work that needs your permission many times, so the prompts stay out of your main conversation
- with **Let agents use a browser** on, checking UI work in the browser while it keeps building

Small or tightly linked work it still does itself. It says what it's handing off before it does, each helper opens in its own terminal where you can watch it, and you get a notification when one starts. It runs no more helpers at once than **Terminals an agent may open** allows. Each helper is a full Claude session: it asks for its own permissions and uses its own share of your usage.

The skill teaches Claude these commands; you don't need to type them, but you can, from any Terminus terminal:

| Command | What it does |
| --- | --- |
| `whoami`, `list` | This terminal's id and status; the terminals in its group |
| `open [--name] [--command] [--placement] [--cwd]` | Opens a terminal in the group |
| `run <id> <command>`, `read <id>`, `wait-output <id> <pattern>` | Runs a command in a shell terminal, prints its recent output, waits for a line to appear |
| `close <id>` | Closes a terminal the caller opened |
| `prompt <id> <text> [--now]`, `wait <id>`, `result <id>` | Messages another session, waits for it, prints its last reply |
| `delegate <task>` | Starts a new Claude session on a task; the result comes back on its own |
| `status [text]`, `notify <body> [--title]` | Sets the inbox card's status line; notifies you |

Each is run as `"$TERMINUS_CLI" <command>` and prints JSON. They work only while agent control is on.

**Limits.** An agent sees only the terminals in its own group. It can't type into a session that is waiting on a permission prompt, and it can't start anything with Claude's permission checks bypassed (`--dangerously-skip-permissions`, `--permission-mode bypassPermissions`). One agent can have at most four terminals open that it opened itself (configurable up to 12), and a terminal an agent opened can't open more or run commands in one you opened, even after Obsidian restarts. Opens, runs, messages and delegations are limited to 40 per 10 minutes per agent. These are guardrails rather than a sandbox: an agent can already run any shell command its permissions allow, and nothing here gives it more than that.

### Agent browser

<p align="center">
  <img src="screenshots/agent-browser.gif" alt="An agent filling in a sign-up prototype in the agent browser: its pixel companion waves, walks to each field as it types and picks, gets cross at a covered button, cheers with a heart when the thanks message appears, puts on sunglasses for a screenshot, then dozes" width="760">
</p>

Off unless you turn it on, and only with agent control on: **Settings → Terminus → Agent control → Let agents use a browser**. An agent can then open a browser view beside its terminal and use a page the way a person would: read it, click, type, pick from a menu, wait for something to appear, read the console and take screenshots. It's for checking UI work: open the prototype it just built, or the dev server it just started, and try it.

- **Prototypes from the vault.** `browser open --path prototype/index.html` serves the file's folder over a private local address, so relative links, scripts and `fetch` work as they would on a real server. Only files in the vault or the agent's working folder, and never anything under a dot-folder such as `.git` or `.obsidian`.
- **Local dev servers.** `browser open --url http://localhost:5173` opens a server running on your computer.
- **You can see what it does.** The agent gets its own cursor on the page, with a small pixel companion in its group's colour (or your accent colour) that walks to each element it clicks or types into and says what it's doing. It cheers when a page shows what the agent waited for, puts on sunglasses for a screenshot, looks alarmed at a console error, gets cross when an action is refused, hovers in place while its Claude session is still working in the terminal, and dozes once the turn ends. A thin edge frames the page while the agent acts, and the strip above names the agent driving it.
- **You can see where it's editing.** When a Claude session edits a page open in the browser, whether an agent opened it or you did, the companion walks to the part about to change and says what it is: a heading's words, a button, a stylesheet's rule, or the review comment it's working on. It comes at the start of the turn when your prompt names the page's file or the session edited the page before, catches up on edits made while the tab was in the background, and stays until the turn ends. A scan line in the session's colour sweeps down the page while the edits come in. The bot button in the bar hides the companion and the scan line in every browser tab, if you'd rather not see them.
- **Your focus stays yours.** Clicks and typing go to the page only; whatever you're typing in elsewhere keeps the keyboard.

| Command | What it does |
| --- | --- |
| `browser open --path <file>` / `--url <localhost address>` / `--site <id>` | Opens a browser beside the agent |
| `browser sites` | Lists the local sites other plugins offer, to open with `--site` |
| `browser snapshot <id>` | Prints the page as text, with a ref (`e12`) for each element |
| `browser click <id> <ref>`, `type <id> <ref> <text>`, `press <id> <key>`, `select <id> <ref> <value>` | Acts on the page; `--snapshot` prints a fresh snapshot after |
| `browser wait <id> --text <text>` | Waits for text to appear (or `--gone` for it to go) |
| `browser screenshot <id>`, `console <id>` | Saves a PNG and prints its path; prints console messages |
| `browser navigate <id>`, `back <id>`, `reload <id>`, `list`, `close <id>` | Moves around; lists and closes browsers |
| `browser notes <id>`, `reply <id> <note> <text> [--fixed]` | Reads your review comments; answers one beside the page |

**Why only pages on your computer.** The agent browser never opens outside websites, not even by following a link from a local page. Everything a page says goes straight to the agent, which runs with your shell permissions: a website could hide instructions for it in its text, and an agent on the open web could submit forms or type your files into a site. Keeping it to your own computer keeps the browser to what it's for, checking your own work, without opening that door. A local page can still load scripts, fonts and images from the internet, so prototypes that use a CDN work normally.

**Limits.** The browser has its own session that forgets everything when Obsidian quits, so nothing you're signed in to elsewhere is shared. Every permission (camera, microphone, location, notifications, clipboard) is refused, and downloads and pop-ups are blocked. An agent can have three browsers open, and reaches only the browsers of agents in its own group. A screenshot needs the browser visible: one behind another tab can still be read and clicked, but not captured.

### Review pages with Claude

<p align="center">
  <img src="screenshots/browser-review.png" alt="Review mode in the Terminus browser: numbered pins on a page, a comment box with Change, Question and Keep, and a list of comments Claude has answered" width="760">
</p>

Look over a page in the Terminus browser, point at what you want changed and let Claude do it, without copying anything into a chat. It works on a prototype an agent opened, a dev server, or a site another plugin offers.

1. **Turn on Review** in the browser's toolbar and click any element. A pin drops where you clicked, and a box opens for your comment.
2. **Pick what it is.** Hover a type for what it means:
   - **Change**: ask for an edit. Claude changes the page, then you check the result.
   - **Question**: ask without asking for a change. Claude answers and leaves the page alone.
   - **Keep**: mark something as right as it is. Claude won't touch it while it works on your other comments, and the comment needs no words.
3. **Send them to a Claude session**, or to a new one: **New Claude session** opens a terminal running Claude with your comments typed in. They go as one message, queued until its current turn ends. Each comment carries the element, a selector, a cropped screenshot and, when Terminus can tell, the file behind the page, so Claude knows exactly where to look.
4. **Claude answers beside the page.** Each pin turns green when there's an answer. For a change, choose **Looks right** or **Not yet…** to send a follow-up with the conversation so far. Sending comments to a session lets it reach that browser too, so it can reload the page and check its own work.

**Keep, checked.** When you mark something Keep, Terminus remembers how it looks: its text, attributes and visible styles. After every page load and every answer from Claude it compares again, and if a kept element changed it warns you on the pin and in the list, with what changed. Ask Claude to restore it, or keep the new look. Sizes are only compared at the same page width, so resizing the pane doesn't set it off.

Comments last for the Obsidian session and come back when you reopen the page; nothing is written to your vault. Comments on other pages of the same site are listed at the bottom.

**Pins stay on what you commented on.** A pin follows its element as the page scrolls and reflows, and finds it again by its text after a reload or an edit, even if it moved. It stays on its slide in a deck, its screen in a prototype, its dialog or sheet, and inside a device frame. When a comment's element isn't showing, its card says where it is, such as "On slide 3 of 5", and **Show on the page** takes you there: it opens the page, turns the deck, or switches the frame's screen. A sheet or menu you opened by clicking can be reopened with **Retrace**, which repeats your last clicks. If the element is gone or now appears twice, the pin stays where you dropped it, dashed, and the card says why.

**Edits show up.** When a page comes from a file in your vault, the browser reloads it when that file, or a stylesheet or script beside it, changes, so Claude's edits appear as they land. **Reload** asks the site to bring its copy up to date first, so a Vault Publisher preview of a note is rebuilt after the note changes. A page that edits its own file, such as one in Vault Publisher's Edit mode, isn't reloaded for its own edits, so you stay on the slide or scroll position you were editing. To stop reloads for a while, turn off **Live reload** in the bar: a dot on **Reload** then tells you the page's files have changed. It's per tab, and on again in a new one. `Cmd/Ctrl+R` reloads too, as in any browser, whether you're in the page or on its bar, and the globe at the left of the bar takes you back to the page the browser opened on.

**Open pages yourself.** You don't need an agent to use the browser: **Open a local page in the browser** in the command palette opens a localhost address (a dev server, say) or a site another plugin offers. This works whether or not agents may use the browser; that setting only governs what agents can do. For Claude to answer in the browser itself, turn on **Let agents use a browser**; without it, your comments still reach Claude as a message, and it replies in the terminal.

**Sites from other plugins.** A plugin that serves something locally, often behind a token it keeps to itself, can offer it to Terminus: Terminus asks the plugin for the address only when the site is opened, and never shows that address to an agent. [Vault Publisher](https://github.com/NoteNerdOfficial/vault-publisher) offers its site preview this way, so its **Open in Terminus** button, or `browser open --site vault-publisher-preview` from an agent, opens the preview here. For plugin authors:

```ts
const terminus = this.app.plugins.getPlugin("terminus")?.api;
if (terminus?.version >= 1) {
  this.register(
    terminus.registerSite({
      id: "my-preview",
      name: "My preview",
      open: async () => startServer(), // returns http://127.0.0.1:<port>/?token=…
      sourceFor: (pageUrl) => null, // optional: the vault file behind a page
      refresh: async (pageUrl) => {}, // optional: bring the page up to date before Reload
      shouldReload: async (pageUrl, vaultPath) => true, // optional: false when the page already shows that file's change
    })
  );
}
// Terminus fires "terminus:api-ready" on the workspace when it loads after you.
```

### Review notes with Claude

<p align="center">
  <img src="screenshots/note-review.png" alt="Reviewing a note: a kept line marked with a lock, a comment box with Change, Question and Keep open on another line, and the session's card in the Agent inbox with two queued comments ready to send" width="900">
</p>

The same Change, Question and Keep comments work on your notes. Select some text in a note, right-click and choose **Review with Terminus…** (or run **Review selection**, which you can give a hotkey). Multi-agent only.

- **Pick the type and write the comment.** A Keep needs no words.
- **Choose who gets it.** The **To** menu lists the running Claude sessions, the one that last edited the note first, and **New Claude session**, which opens a terminal running Claude with your comment typed in. When no session is running it's the only choice.
- **Add, or send now.** **Add** queues the comment on the session's card in the Agent inbox, alongside comments on its edits. **Send now** sends just this one, as soon as the session is between turns.

**Queued comments on the card.** They're numbered in the order they'll be sent and go together as one message with **Send all to …**, so Claude sees every Change, Question and Keep at once. Drag a comment to reorder it, or use the pencil to edit its text or type. Queued messages, which go one per turn, sit just below in the same style.

**Keep, marked and checked.** Kept text gets a faint highlight and a lock: hover the lock for your reason, click it to stop keeping the text. Terminus finds the passage by its text, so edits elsewhere in the note don't lose it. Whenever Claude edits the note, Terminus checks each kept passage. If the edit changed one, that edit's row in the Agent inbox and Pending Changes says "changed text you marked Keep" and a notice tells you, with the diff and Reject right there. Rejecting the edit brings the text, and its mark, back. Only Claude's edits count: changing kept text yourself never sets it off. Keeps last for the Obsidian session and are never written into the note.

## Commands

All of these appear in the command palette under `Terminus:`. None ship with a default hotkey — Obsidian's plugin guidelines advise against claiming key combinations on a user's behalf — so assign your own in **Settings → Hotkeys** for any you use often.

| Command |
| --- |
| Open |
| Open in new tab |
| Open in split right |
| Open in split down |
| Open in new window |
| Open Pending Changes |
| Open agent inbox |
| Jump to next session that needs attention |
| Open Action Log |
| Getting started |
| Rescue closed terminal |
| Open a local page in the browser |
| Review selection *(Multi-agent)* |
| Increase terminal font size |
| Decrease terminal font size |
| Reset terminal font size |
| Accept oldest pending change |
| Reject oldest pending change |
| Keep all pending changes |
| Reject all pending changes |
| New group *(Multi-agent)* |
| Switch group… *(Multi-agent)* |
| Go to terminal or group… *(Multi-agent)* |
| Move tab to group… *(Multi-agent)* |
| Close group *(Multi-agent)* |
| Start Claude on this note *(Multi-agent)* |
| Send a task to a new terminal… *(Multi-agent)* |

## How it works

**Review workflow.** The plugin auto-provisions a project-scoped `.claude/settings.local.json` in your vault wiring a `PreToolUse` hook (matching `Edit|Write|NotebookEdit`, and separately `Bash`) to a bundled script. That script POSTs the tool call to a local, loopback-only HTTP server the plugin runs, which records the file's current content (before the write happens) and lets the hook return immediately, so Claude is never blocked. Rejecting a change later writes that recorded content back to disk.

**Knowing when a turn ends.** The same file also gets a `Stop` hook, pointing at a second bundled script that pings the same server when Claude finishes a turn. Nothing in the `PreToolUse` stream can express "no more writes are coming" — a turn goes quiet whenever Claude is thinking or running non-write tools — so without it the activity chip has to guess with a timer and either drops mid-turn or lingers past the end. It's a bodyless ping that writes nothing to stdout, since a `Stop` hook's stdout is how a hook tells Claude Code to *block* stopping.

**Knowing when Claude needs you.** A third hook, `Notification`, points at a third bundled script and fires whenever Claude Code needs permission to use a tool or has sat idle waiting on input. Both are "a human needs to look here" moments, so either one lights up that terminal's tab dot the same way, without the plugin parsing the notification's message text. The `Stop` hook (above) or focusing that tab, whichever comes first, clears it again.

**Multi-agent.** Both experiences also get `SessionStart` and `UserPromptSubmit`, which shell-change detection needs to know when a session restarts and when a turn begins. The Multi-agent experience adds hooks for `SessionEnd` and `StopFailure` (and, while subagents are tracked, the Agent tool's `PreToolUse`, `SubagentStart` and `SubagentStop`) to the same bundled bridge scripts. The Read tool's `PostToolUse` is matched in Multi-agent too, so a group can show which files Claude read. Every event carries its terminal's own token, so a session, its subagents and their edits are always attributed to the right terminal. Nothing polls. If your vault path contains a space, the hook commands are written single-quoted so the shell runs them correctly.

**Claude in any folder.** Claude reads a project's `.claude/settings.local.json` only when it's started in that project, so a terminal left in a code repository, or a helper opened in its sender's folder, would otherwise never report back. Every Terminus terminal (zsh or bash) therefore also wraps `claude` to pass the same hooks with `--settings`, from a `claude-settings.json` in the plugin's folder. A `claude` alias of your own keeps working with `--settings` added to it, and a `claude` function of your own is left alone. In the vault itself the hooks are found in both places, and Claude Code runs each one once. Claude started some other way — from fish, or as `command claude` — still gets the hooks in the vault, as before.

**Tying a change to the request behind it.** Every hook payload carries a `prompt_id`, and — checked against Claude Code 2.1.304 — one id covers a whole user turn, across every API request inside it, while a subagent's calls carry their *lead's* id rather than one of their own. `UserPromptSubmit` and `Stop` carry the same id, so the prompt text, the edits it caused and the moment the turn ended all join up without inferring anything from event order. That is what the inbox groups by, and what each session-log entry is built from.

**Noticing shell edits.** A `Bash` call carries no diff of its own, so it is matched on both `PreToolUse` and `PostToolUse`: the first snapshots the files the command looks like it will write, the second re-reads them, and the difference is the change. Both carry the same `tool_use_id`, which is what pairs them. That covers `>`, `>>`, heredocs, `tee`, `sed -i`, `cp`, `mv`, `touch` and `rm` — anything naming its target. A heredoc's body is stripped before the command is parsed, so a note containing `>` or quotes is never read as shell syntax. For a file written indirectly, where no path appears at all, "Detect shell changes" reads `git status` as a turn begins and again as it ends and reports whatever changed in between that no hook and no snapshot accounted for. The baseline is per turn rather than per session because that is what keeps your own edits out of the result: yours happen between turns, whereas during one Claude is the only writer. It asks git for `--show-cdup` rather than `--show-toplevel`, so a vault reached through a symlink is spelled the same way the hook payloads spell it. Outside a git repository it does nothing at all.

All three hooks are added without disturbing anything already in that file, and Claude Code reads hooks at session start — so a `claude` that was already running when the plugin first provisioned them picks them up on its next start.

**Notifications.** The same hook events drive them: a session's status changing into "needs input" or "finished" starts a one-second timer, and the notification is shown only if that is still the status when it fires and the terminal isn't the one you're looking at. System notifications go through the browser `Notification` API, so your OS lists them as Obsidian's. The ding is generated with WebAudio, because a plugin release can't ship a sound file.

**Agent control.** Every terminal's shell gets `TERMINUS_CLI` (a small Python client in `resources/terminus_cli.py`) and `TERMINUS_TERMINAL_ID` alongside the hook port and token it already had. The client POSTs to `/api` on the same loopback server, authenticated by the terminal's own token, so the plugin always knows which terminal is asking and can scope what it may do to that terminal's group. Waiting is a long-poll on the session store, which the hooks keep current, so a wait ends as soon as the `Stop` hook lands. A delegated session's full closing message is kept for its sender, since the inbox only keeps a preview, and is queued into the sender's input through the same queue the inbox's **Queue** button uses — so the sender gets it as a new message once it's between turns, instead of having to sit in a `wait`. The skill in `.claude/skills/terminus/SKILL.md` is written while agent control is on and removed when it's turned off; a copy you've replaced with your own is left alone. With **Let agents delegate on their own** on, the skill gains a section on when to delegate unasked, and the `SessionStart` hook adds a one-paragraph reminder to each new session's context (not to helpers, which can't open helpers of their own): the session-event bridge prints the server's reply, which is empty for every other event.

**Group files.** `SessionStart` and `UserPromptSubmit` are the two hooks whose output Claude Code adds to a session's context. At `SessionStart` the plugin answers with the group's files and the files to ignore, as paths relative to the session's folder; at `UserPromptSubmit`, with only what was added to or taken off either list since. A `PreToolUse` hook on the Read tool refuses a file on the Ignored list, answering Claude Code's `deny` decision with the reason; for any other file, or when Obsidian doesn't answer, the read goes ahead. Each terminal remembers what its session was last told, which is also how the sidebar knows what is still waiting to be delivered. A helper terminal, which has its own task, is told nothing.

**Terminal.** There's no native-addon PTY dependency (no `node-pty`, no Electron-ABI rebuild headaches). A small bundled Python script (`resources/pty_helper.py`) allocates a real pseudo-terminal via Python's stdlib and proxies bytes between the PTY and its own stdio; the plugin talks to it with a plain `child_process.spawn`. The terminal UI is `xterm.js`.

**Shell integration.** Two tiny rc scripts (`resources/shell-integration/{zsh,bash}/`) get sourced by redirecting `ZDOTDIR` (zsh) or `HOME` (bash) for the *spawned shell only*, never the plugin's own Python helper process, restoring the real value immediately and chain-loading your actual `.zshrc`/`.bash_profile` before adding invisible `OSC 133` command-boundary markers and an `OSC 7` current-directory marker around each prompt. Nothing on disk is modified.

**Command help.** "Explain this" and "Suggest a fix" are standalone `claude -p` calls with `--allowedTools ""` (no file or shell access, pure Q&A), independent of whatever's running in any terminal, so they work even if no terminal has `claude` open at all.

**Wiki-link autocomplete.** A real terminal has no local echo: everything on screen is echoed back by the *remote* shell's own readline, not rendered by the plugin. So typing `[[` can't be reacted to after the fact; it's intercepted before either character ever reaches the shell, and a resolved link/path is written in its place only once you actually pick one.

## Requirements

- macOS or Linux (Windows isn't supported; shell integration and the PTY helper are Unix-specific).
- Python 3.9+ (`pty_helper.py` uses `os.waitstatus_to_exitcode`, added in 3.9) and the [`claude` CLI](https://claude.com/product/claude-code) installed and logged in. Both are auto-detected (including a login-shell `PATH` lookup, since Obsidian launched from Finder/Dock often inherits a minimal one); if detection ever picks the wrong binary, Settings has manual overrides for the shell and Python 3 paths.
- On some machines, Claude Code's normal Keychain-based login can't be read by "Explain this" / "Suggest a fix" (a spawned background process asking for another app's Keychain item can hang indefinitely). If those hang or fail, run `claude setup-token` in a real terminal and paste the result into Settings → Advanced → "Claude Code auth token", then use the Test button next to it to confirm -- takes effect immediately, no restart needed.
- `git` is optional. It powers the "vs git HEAD" diff view, the branch shown on each inbox card, and shell-change detection. Without it — or outside a repository — those three simply don't appear, and nothing else changes.

## Development

```sh
npm install
npm run dev    # unminified build with inline sourcemaps
npm run build  # typecheck + minified production build
npm test       # typecheck the tests, bundle them, run them
```

The build bundles `src/main.ts` into `main.js` with esbuild, and regenerates `styles.css` from `src/css/custom.css` plus xterm.js's own stylesheet. Copy (or symlink) the plugin folder into `<vault>/.obsidian/plugins/terminus/` and enable it in **Settings → Community plugins**.

### Tests

`npm test` runs Node's built-in test runner over `test/*.test.ts`. No test framework and no new dependencies: `scripts/buildTests.mjs` bundles each file with esbuild (already a dev dependency), since Node can't load TypeScript and the plugin's modules import `obsidian`, which only exists inside Obsidian. That import is aliased to a small stub in `test/helpers/`, and `test/tsconfig.json` typechecks the tests, which the production build deliberately doesn't — a release shouldn't fail on a test's types.

They cover the logic that can be exercised without a running vault, which is where the bugs have actually been:

| File | What it pins down |
| --- | --- |
| `test/gitStatus.test.ts` | Shell-edit detection against a real git repo: paths with spaces, a rename's trailing source field, deletions, ignored files, and work already dirty before the turn |
| `test/inboxModel.test.ts` | Turn records, active time, and the two grouping rules worth getting right: a row touched by several turns belongs to the first, and a subagent's edits belong to the lead's turn |
| `test/sessionLog.test.ts` | The session log's lifecycle against an in-memory vault: one note per session, numbering past the 50-turn cap, `/clear` closing the old note, a restart continuing the same one, an interrupted turn surviving, and the abandoned sweep |
| `test/sessionLogFormat.test.ts` | The exact text a note is made of, including that a prompt can't break out of its blockquote, forge a turn heading, or inject frontmatter |

Anything that needs Obsidian itself — the inbox's rendering, the terminal, the hook bridges — is still verified by hand in a vault.

## Layout

| Path | Role |
| --- | --- |
| `src/main.ts` | Plugin entry: lifecycle, commands, settings persistence |
| `src/settings.ts` | Settings tab + settings type/defaults |
| `src/views/TerminalView.ts` | The terminal panel: xterm.js, PTY wiring, failure badges, rename/color identity |
| `src/views/PendingChangesView.ts` | The Pending Changes sidebar panel |
| `src/views/AgentInboxView.ts`, `TerminusSidebarView.ts` | Multi-agent: the Agent inbox (right) and the groups sidebar (left) |
| `src/groups/` | Group logic: controller, menus, naming, notes, snooze presets, tab visibility, fork command, the "Go to terminal or group" picker |
| `src/state/AgentSessionStore.ts`, `GroupStore.ts`, `InboxUiState.ts`, `DelegationStore.ts`, `inboxModel.ts` | Session status, groups, how the inbox is arranged, delegated tasks, and sorting sessions into cards |
| `src/views/DiffSplitView.ts` | The Split Diff view (one pending change, opened per-file) |
| `src/diff/buildDiffLines.ts`, `renderDiff.ts` | Line-structured, word-emphasized diff model + gutter/minimap rendering |
| `src/diff/hunks.ts` | Groups a diff into context runs and hunks with stable offsets, shared by the Split Diff renderer and per-hunk resolution |
| `src/diff/renderSplitDiff.ts` | Renders the Split Diff view's side-by-side body and per-hunk controls |
| `src/pty/PtyProcess.ts`, `shellDetect.ts`, `shellIntegration.ts` | Node-side PTY process wrapper, binary resolution, shell-integration env |
| `src/terminal/oscHandler.ts` | Shared workaround for xterm.js's non-functional public `registerOscHandler` |
| `src/terminal/CommandTracker.ts` | OSC 133 command-boundary/exit-code tracking |
| `src/terminal/CwdTracker.ts` | OSC 7 working-directory tracking |
| `src/terminal/TerminalLinks.ts` | Clickable file paths and URLs in terminal output |
| `src/terminal/linkTargets.ts` | Finding the paths, wikilinks and URLs in a line of output, and resolving them to files |
| `src/terminal/fontCatalog.ts` | Installed-monospace-font detection for the settings dropdown |
| `src/terminal/WikiLinkAutocomplete.ts` | `[[` fuzzy note picker inside the terminal |
| `src/terminal/TerminalColorPicker.ts`, `colorPalette.ts`, `tabHeaderColor.ts` | Color-swatch popover, preset palette, and the native-tab tint/title-refresh/needs-attention dot |
| `src/server/ReviewServer.ts`, `diff.ts` | Local hook-bridge HTTP server, diff computation |
| `src/notify/Notifier.ts`, `notifyRules.ts` | Notifications: delivery, sound, and the pure rules for when one is due and for OSC 9/777 |
| `src/agentApi/AgentApi.ts`, `policy.ts`, `skill.ts` | Agent control: the `/api` methods, their guardrails, and the skill written to `.claude/skills/terminus` |
| `src/state/PendingChangesStore.ts`, `ActionLog.ts` | In-memory pending/undo state, persisted action log |
| `src/state/ClosedTerminalBuffer.ts` | Ring buffer backing "Rescue closed terminal" |
| `src/hooks/provisionSettings.ts`, `hookSpecs.ts`, `provisionResources.ts`, `types.ts` | `.claude/settings.local.json` and `--settings` file provisioning, the hook list they share, writing `resources/` out on load, hook payload types |
| `src/editor/inlineDiff.ts`, `openWithDiff.ts` | CodeMirror 6 inline diff overlay, and opening a changed file |
| `src/util/systemOpen.ts` | Handing a file to the OS, for paths Obsidian can't open in a leaf |
| `src/onboarding/gettingStarted.ts` | Bundled first-run and getting-started copy |
| `src/backlinks/breakage.ts` | Backlink-breakage detection |
| `src/git/gitDiff.ts` | Git HEAD baseline diff |
| `src/git/gitStatus.ts` | Per-turn `git status` snapshots behind shell-change detection |
| `src/state/SessionLog.ts`, `sessionLogFormat.ts` | Per-session notes in the vault: the vault I/O, and the pure formatters that fix their exact wording |
| `src/claude/headlessAssist.ts` | Standalone `claude -p` calls for explain/suggest-fix |
| `src/modals/` | Action log, command-help, confirm, rename, rescue-terminal, getting-started and "What's new" modals |
| `test/`, `scripts/buildTests.mjs` | Node `--test` suite and the esbuild step that makes it runnable (see Development) |
| `resources/pty_helper.py` | PTY allocation helper (spawned by the plugin) |
| `resources/hook-bridge.sh` | `PreToolUse` hook → local server bridge |
| `resources/turn-end-bridge.sh` | `Stop` hook → local server bridge (end of turn) |
| `resources/notification-bridge.sh` | `Notification` hook → local server bridge (needs-attention dot) |
| `resources/shell-integration/{zsh,bash}/` | Shell rc scripts for command tracking and cwd tracking |
| `resources/terminus`, `terminus_cli.py` | The agent control command-line client (`$TERMINUS_CLI`) |

## License

MIT. See [LICENSE](LICENSE).

## Support

Terminus is free and built by one person. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/notenerd). It helps keep the plugin maintained.
