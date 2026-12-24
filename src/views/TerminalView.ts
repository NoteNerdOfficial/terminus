import { ItemView, Menu, Notice, Platform, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { webUtils } from "electron";
import { IDecoration, ITheme, Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebglAddon } from "@xterm/addon-webgl";
import {
  pathJoin,
  pathRelative,
  pathIsAbsolute,
  pathBasename,
  randomHex,
  getAllEnvVars,
  bufferToBytes,
  fileExistsSync,
  getEnvVar,
  readTextFileIfExists,
} from "terminus-node-bridge";
import { PtyProcess } from "../pty/PtyProcess";
import { getShellIntegrationEnv } from "../pty/shellIntegration";
import { buildDiff, DiffResult } from "../server/diff";
import { detectBacklinkBreakage } from "../backlinks/breakage";
import { CommandTracker, TrackedCommand } from "../terminal/CommandTracker";
import { CwdTracker } from "../terminal/CwdTracker";
import { registerOscHandlerSafe } from "../terminal/oscHandler";
import { parseOscNotification } from "../notify/notifyRules";
import { WikiLinkAutocomplete } from "../terminal/WikiLinkAutocomplete";
import { registerTerminalLinks } from "../terminal/TerminalLinks";
import { openTerminalColorPicker } from "../terminal/TerminalColorPicker";
import { refreshTabHeader, refreshPaneTitle, refreshTabPendingDot } from "../terminal/tabHeaderColor";
import { CommandHelpModal } from "../modals/CommandHelpModal";
import { RenameTerminalModal } from "../modals/RenameTerminalModal";
import {
  BashToolHookPayload,
  FileToolHookPayload,
  NotificationHookPayload,
  PreToolUseHookPayload,
  SessionEventHookPayload,
  StopHookPayload,
} from "../hooks/types";
import { parseShellWriteTargets } from "../server/shellWrites";
import { getGitBranch } from "../git/gitBranch";
import {
  changedSince,
  isNewFile,
  isRenameOrCopy,
  readGitFileAtHead,
  readGitStatus,
  type GitStatus,
  type GitStatusEntry,
} from "../git/gitStatus";
import type { ShellChange } from "../state/AgentSessionStore";
import { withoutInheritedClaudeSession } from "../pty/claudeSessionEnv";
import { addDelegateItem, addForkItem, addMoveItems } from "../groups/groupMenus";
import { isSessionId, resumeCommand } from "../groups/forkSession";
import { isOpenGroup } from "../state/GroupStore";
import { savedDepth } from "../agentApi/policy";
import { sessionStartContext } from "../agentApi/skill";
import { draggedVaultItems, itemEntry, parseObsidianFileUri } from "../groups/draggedFiles";
import { closestEntry, entryName } from "../groups/groupEntries";
import { NoteOfferChip } from "../groups/NoteOfferChip";
import { notesToOffer } from "../groups/noteOffer";
import { composeIgnoredContext, composeIgnoredDelta, composeNotesContext, ignoredReadDenial, composeNotesDelta, joinContext, notePathDisplay } from "../groups/groupNotesContext";
import { recordOpened, type OpenedFile, type OpenedKind } from "../groups/claudeOpened";
import { HOOK_SETTINGS_FILE } from "../hooks/hookSpecs";
import { titleFromBranch, titleFromClaude, titleFromCommand, titleFromPrompt } from "../groups/groupNaming";
import { errorMessage } from "../util/errors";
import type TerminusPlugin from "../main";

/** How long a command must run before it names its terminal: long enough
 *  that "git status" doesn't, short enough that "npm run dev" does soon. */
const COMMAND_NAME_DELAY_MS = 3000;

/** SessionEnd reasons that mean the user finished with the session
 *  (quit Claude, /clear, logged out). Anything else -- "other", which is
 *  what Obsidian quitting or the shell being killed looks like -- leaves it
 *  to be resumed. */
const SESSION_DONE_REASONS = new Set(["prompt_input_exit", "clear", "logout"]);

export const TERMINUS_VIEW_TYPE = "terminus-view";

// Caps how much scrollback gets written into workspace.json on save/restore
// -- generous enough to feel continuous across an Obsidian restart, bounded
// enough not to bloat the workspace layout file.
const SCROLLBACK_PERSIST_LINES = 1000;
/** How long a serialized scrollback snapshot stays reusable (see
 *  serializeScrollback). getState() is public surface that anything can call
 *  as often as it likes -- Obsidian on every layout save, and any other plugin
 *  walking the workspace, which a tab-manager plugin does on a timer. Left
 *  uncached, each of those calls re-serializes the full buffer synchronously
 *  on the thread xterm.js needs to accept keystrokes and repaint, which is
 *  felt directly as the terminal going unresponsive. Two seconds is short
 *  enough that a persisted transcript is never meaningfully behind (a restore
 *  already announces itself as a previous session's) and long enough to
 *  collapse any burst of callers into a single serialization. */
const SCROLLBACK_CACHE_TTL_MS = 2000;
/** Backstop for the "editing" chip, measured from the last reported write.
 *  The real end-of-turn signal is the Stop hook (see onTurnEnd), which is
 *  what normally clears the chip; this only catches the cases where that
 *  ping never arrives -- a `claude` session that was already running when
 *  the Stop hook got provisioned, a user settings file that drops it, a
 *  crashed CLI. Generous, because a legitimate turn can sit for minutes
 *  between writes and cutting it short is the exact bug the Stop hook was
 *  added to fix; the only cost of being wrong here is a stale chip. */
const ACTIVITY_FALLBACK_MS = 5 * 60 * 1000;

/**
 * xterm.js measures character cell width via Canvas 2D's `context.font`,
 * which cannot resolve a CSS custom property like "var(--font-monospace)" --
 * it silently falls back to a mismeasured default, producing the "odd
 * spacing between letters" symptom. Resolve Obsidian's actual configured
 * monospace font to a literal string at runtime instead.
 */
function resolveMonospaceFontStack(): string {
  const resolved = getComputedStyle(activeDocument.body).getPropertyValue("--font-monospace").trim();
  const fallback = "Menlo, Monaco, Consolas, monospace";
  return resolved ? `${resolved}, ${fallback}` : fallback;
}

/**
 * Same rationale as resolveMonospaceFontStack(): xterm's `theme` option
 * needs literal color strings, not CSS custom properties, so Obsidian's
 * computed theme variables are read once (and re-read on Obsidian's own
 * "css-change" event) rather than passed through as var(...) references.
 */
/** Wraps a path in single quotes for safe insertion into a shell input
 *  line, escaping any embedded single quotes with the standard '\'' trick.
 *  Only bothers quoting when the path actually needs it (contains a space
 *  or a shell-meaningful character) -- a plain path stays unquoted so it
 *  reads naturally for the common case. */
/** How long to wait after typing a prompt before pressing Enter: longer for longer prompts. */
export function submitDelay(prompt: string): number {
  return Math.min(2000, 250 + Math.round(prompt.length / 4));
}

function shellQuoteIfNeeded(path: string): string {
  if (!/[\s'"$`\\!*?[\](){}<>|;&~]/.test(path)) return path;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** Note titles are long and their distinguishing part is often the tail
 *  ("... draft v2.md"), so plain end-ellipsis collapses every file in a
 *  folder to the same string. Keeps both ends instead. CSS can't do this
 *  -- text-overflow only cuts one end. */
function middleTruncate(text: string, max = 26): string {
  if (text.length <= max) return text;
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/** A dropped OS file's absolute path used to be readable straight off
 *  `File.path` -- Electron deprecated and then (Electron 32, bundled since
 *  Obsidian 1.7ish) removed it, requiring `webUtils.getPathForFile()`
 *  instead (verified empirically: Obsidian's own paste/drop handling in
 *  app.js already switched to it). Falls back to the old property for
 *  older Electron builds, since both have shipped in the wild. */
function getOsFilePath(file: File): string | undefined {
  if (!Platform.isDesktopApp) return undefined;
  try {
    const path = webUtils?.getPathForFile(file);
    if (path) return path;
  } catch {
    // webUtils unavailable or refused this File -- fall through.
  }
  return (file as File & { path?: string }).path;
}

function resolveXtermTheme(): ITheme {
  const style = getComputedStyle(activeDocument.body);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: v("--background-primary", "#1e1e1e"),
    foreground: v("--text-normal", "#dcdcdc"),
    cursor: v("--text-accent", v("--interactive-accent", "#dcdcdc")),
    selectionBackground: v("--text-selection", "#3a3d41"),
  };
}

export class TerminalView extends ItemView {
  private term: Terminal | null = null;
  private fitAddon: FitAddon | null = null;
  private serializeAddon: SerializeAddon | null = null;
  private webglAddon: WebglAddon | null = null;
  private pty: PtyProcess | null = null;
  private commandTracker: CommandTracker | null = null;
  private cwdTracker: CwdTracker | null = null;
  private wikiLinkAutocomplete: WikiLinkAutocomplete | null = null;
  private terminalLinks: { dispose(): void } | null = null;
  private oscNotifyHandlers: Array<{ dispose(): void }> = [];
  private readonly failureBadges = new Map<number, IDecoration>();
  private readonly token: string;
  private restoredScrollback: string | null = null;
  private scrollbackApplied = false;
  // Memoized serialize() output plus the two things needed to know whether
  // it's still usable: when it was taken, and whether anything has been
  // written to the buffer since. See serializeScrollback().
  private scrollbackCache: string | null = null;
  private scrollbackCacheAt = 0;
  private bufferDirty = true;
  // The cwd a restored terminal should start its fresh shell in -- read
  // once in setState (before onOpen/startPty run), consumed by startPty().
  private restoredCwd: string | null = null;
  // Assigned eagerly in the constructor (not onOpen) since getDisplayText()
  // can be called by Obsidian before onOpen runs (e.g. restoring tab titles
  // from the saved workspace layout). Resets each session -- not persisted
  // across Obsidian restarts, purely a within-session display identity, not
  // tied to the hook/review token (which is what actually keeps concurrent
  // terminals' PreToolUse traffic correctly isolated).
  private readonly terminalNumber: number;
  private resizeObserver: ResizeObserver | null = null;
  private fontLoadingDoneHandler: (() => void) | null = null;
  private fontRemeasureTimer: number | null = null;
  // Display identity -- purely cosmetic, no effect on the review/hook
  // plumbing (still keyed by `token` above). `color` is a literal CSS color
  // string (see terminal/colorPalette.ts), not an indirect id.
  private customName: string | null = null;
  /** A name Terminus gave the terminal (Multi-agent): Claude's own title for
   *  its conversation, or a long-running command. Never shown over a name
   *  the user typed (customName). Saved in view state. */
  private autoName: string | null = null;
  private autoNameSource: "claude" | "command" | null = null;
  /** A command earns the name only if it's still running after this. */
  private commandNameTimer: number | null = null;
  private color: string | null = null;
  /** The group this terminal belongs to (Multi-agent); null when ungrouped.
   *  Saved in view state, so it survives restarts with the tab. */
  private groupIdValue: string | null = null;
  /** A one-off command to run instead of the global startup command, and a
   *  prompt to type (unsent) once Claude's session starts -- "Start Claude
   *  on this note". Taken from the opening view state and never saved, so
   *  a restart doesn't launch it again. */
  private launch: { command: string; prompt?: string; submit?: boolean } | null = null;
  private pendingPrompt: string | null = null;
  /** Press Enter after typing pendingPrompt: a task an agent delegated
   *  (agent API), which nobody is there to send by hand. */
  private submitPendingPrompt = false;
  /** The Claude session running here, and the folder Claude finds it by
   *  (Multi-agent). Saved in view state from SessionStart until the user
   *  ends it, so a restart -- including a crash -- can pick it back up. */
  private claudeSession: { id: string; cwd: string } | null = null;
  /** How far from the user this terminal is (see MAX_OPEN_DEPTH). Saved
   *  with the layout, so a restart doesn't let a helper open more. */
  private agentDepthValue = 0;
  /** The group notes this terminal's Claude session was last told about
   *  (see groupNotesContext): set at SessionStart, moved on with each
   *  message. Null until a session here has been told anything, so a session
   *  already running when Terminus loaded gets the whole list with its next
   *  message. Not saved: a resumed session starts again with SessionStart. */
  private toldNotes: string[] | null = null;
  /** Likewise for the files it was asked to ignore. */
  private toldIgnored: string[] | null = null;
  /** Vault files this terminal's Claude session read or edited, and the
   *  ones the user hid from the group's "Claude also opened" (see
   *  groups/claudeOpened.ts). Both start over with the session. */
  private readonly opened = new Map<string, OpenedFile>();
  private readonly openedHidden = new Set<string>();
  /** Notes already offered for the group in this session (see offerNotes). */
  private readonly offeredNotes = new Set<string>();
  /** Reads the Read hook refused this session, by the ignored entry (a
   *  file, or a folder) that refused them. */
  private readonly refusedReads = new Map<string, number>();
  private noteOffer: NoteOfferChip | null = null;
  /** Set by setState when this view is a restored terminal whose saved
   *  session should be resumed once its shell is ready. */
  private resumeOnStart = false;
  /** The shell has reported ready and the startup command (or a resume)
   *  has been decided. Obsidian runs onOpen before setState, so the shell
   *  already exists when the saved state arrives; this, not the PTY, is
   *  what says it's still early enough to resume. */
  private startupDecided = false;
  /** The folder the shell was started in. */
  private spawnCwd: string | null = null;
  // Live "Claude is editing X" chip, floating over the terminal's
  // bottom-right corner (see mountActivityIndicator). Raised by
  // onChangeApplied (once per file this terminal's PreToolUse hook reports)
  // and lowered by onTurnEnd (this terminal's Stop hook), so it stays up for
  // exactly as long as the turn does -- including the stretches in the
  // middle where Claude is thinking or running non-write tools.
  private activityEl: HTMLElement | null = null;
  private activityLabelEl: HTMLElement | null = null;
  /** Backstop only, for a turn whose Stop hook never lands. */
  private activityTimer: number | null = null;
  private readonly activityFiles = new Set<string>();

  // Blinking dot on this leaf's tab header (see tabHeaderColor.ts's
  // refreshTabPendingDot) -- raised by onNeedsAttention (this terminal's
  // Notification hook: Claude needs permission, or is waiting on idle
  // input) and lowered by either onTurnEnd (this terminal's Stop hook) or
  // the user actually looking at this tab (active-leaf-change), whichever
  // happens first. Unlike the activity chip, this has no fallback timer --
  // both of its clear paths are reliable enough (a turn always ends, and a
  // dot the user never focuses is exactly the case it exists to catch)
  // that a timed guess would only risk clearing it too early.
  private isPendingAttention = false;

  // Indirect-write detection (both experiences, "Detect shell changes" on;
  // see git/gitStatus.ts). `turnBaselines` is `git status` as the current
  // turn began, compared against a fresh read when it ends; `hookedFiles`
  // is every file a hook or a Bash snapshot has already accounted for this
  // session, which is what leaves only the writes nothing saw directly.
  // Both are per Claude session, so both reset at SessionStart (a /clear
  // included).
  /** `git status` per repository root as the current turn began. More than
   *  one because Claude's own folder and the vault are often different
   *  repositories -- scanning only the session's cwd missed every change it
   *  made in the vault, and vice versa. */
  private turnBaselines = new Map<string, GitStatus>();
  private readonly hookedFiles = new Set<string>();
  /** Pre-command content of the files each in-flight Bash call looks like it
   *  will write, keyed by tool_use_id so PostToolUse can pair with its own
   *  PreToolUse. Entries are consumed by that post call, and cleared when a
   *  turn or session ends in case one never arrives (an interrupted command,
   *  or a hook that timed out). */
  private readonly shellSnapshots = new Map<string, Array<{ filePath: string; text: string | null }>>();

  constructor(leaf: WorkspaceLeaf, private plugin: TerminusPlugin) {
    super(leaf);
    this.token = randomHex(16);
    this.terminalNumber = plugin.allocateTerminalNumber();
  }

  getViewType(): string {
    return TERMINUS_VIEW_TYPE;
  }

  getDisplayText(): string {
    const auto = this.plugin.experience === "multi-agent" ? this.autoName : null;
    return this.customName ?? auto ?? `Terminus ${this.terminalNumber}`;
  }

  getIcon(): string {
    return this.plugin.settings.ribbonIcon;
  }

  async onOpen(): Promise<void> {
    const container = this.contentEl;
    container.empty();
    container.addClass("terminus-view");
    const xtermContainer = container.createDiv({ cls: "terminus-xterm-container" });

    this.term = new Terminal({
      cursorBlink: this.plugin.settings.cursorBlink,
      cursorStyle: this.plugin.settings.cursorStyle,
      fontSize: this.plugin.settings.fontSize,
      fontFamily: this.plugin.settings.fontFamilyOverride.trim() || resolveMonospaceFontStack(),
      scrollback: this.plugin.settings.scrollbackLines,
      theme: this.plugin.settings.autoThemeTerminal ? resolveXtermTheme() : undefined,
      allowProposedApi: true,
    });
    this.fitAddon = new FitAddon();
    this.serializeAddon = new SerializeAddon();
    this.term.loadAddon(this.fitAddon);
    this.term.loadAddon(this.serializeAddon);
    this.term.open(xtermContainer);
    // Must come after open() -- the addon needs a live canvas to attach to.
    this.loadWebglRenderer();
    this.fitAddon.fit();

    // xterm's DOM renderer measures glyph cell size synchronously off
    // whatever font is *currently* available -- it never itself waits on
    // fonts.ready. If the resolved monospace font (a custom font, or a
    // Nerd Font providing the glyphs a shell prompt needs) is still
    // loading at this point, that first measurement locks in fallback-font
    // metrics: box-drawing/prompt glyphs render as tofu ("?"), and once the
    // real font swaps in, its differently-sized glyphs no longer match the
    // cached cell grid, producing misaligned text that persists until
    // something forces a remeasure -- merely resizing the pane doesn't,
    // since fit() only recomputes cols/rows from the (still-stale) cached
    // cell size. Re-applying the font family once fonts genuinely finish
    // loading forces that remeasure against real metrics.
    void activeDocument.fonts?.ready.then(() => this.applyFontFamily());

    // fonts.ready only covers glyph subsets the browser has already been
    // asked to load by the time it fires -- many custom/variable fonts are
    // split into several @font-face subsets (Latin, symbols, box-drawing,
    // Nerd Font icon ranges), and the browser only fetches each subset the
    // first time something actually tries to paint a codepoint in it. A
    // shell prompt only exercises the ASCII subset early on, so fonts.ready
    // fires and we remeasure -- then minutes later, the first time Claude
    // Code's CLI prints an icon or box-drawing glyph outside that subset,
    // its font file starts loading *after* our one-shot hook already ran.
    // That late-arriving subset repaints with fallback-font tofu and can
    // reintroduce the stale-cell-grid misalignment, with no further
    // remeasure ever firing. Listening for every subsequent "loadingdone"
    // for the life of this view (debounced, since a subset load fires one
    // event per font file, often several in a burst) keeps the cell grid
    // honest for as long as the terminal stays open.
    this.fontLoadingDoneHandler = () => {
      if (this.fontRemeasureTimer !== null) window.clearTimeout(this.fontRemeasureTimer);
      this.fontRemeasureTimer = window.setTimeout(() => {
        this.fontRemeasureTimer = null;
        this.applyFontFamily();
      }, 100);
    };
    activeDocument.fonts?.addEventListener("loadingdone", this.fontLoadingDoneHandler);

    this.applyRestoredScrollbackIfPending();

    // Obsidian fires this on every theme toggle (dark/light, or switching
    // Obsidian themes entirely) -- registerEvent ties its lifetime to this
    // view, so it's torn down automatically on close, no manual dispose.
    this.registerEvent(this.app.workspace.on("css-change", () => this.applyTheme()));

    // Obsidian activating a leaf focuses the leaf, not whatever the view put
    // inside it -- so a terminal that just became the active pane can sit
    // there looking ready (cursor drawn, pane highlighted) while the keyboard
    // still belongs to wherever it was before, which is indistinguishable
    // from the terminal refusing to accept typing. xterm only takes focus on
    // its own via a direct click on the canvas, which misses every other way
    // a pane becomes active: the tab strip, a pane-switching command, a modal
    // closing, or another plugin's sidebar revealing this leaf.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf !== this.leaf) return;
        this.term?.focus();
        this.clearPendingAttention();
        this.plugin.agentSessionStore.seen(this.token);
      })
    );

    this.commandTracker = new CommandTracker(
      this.term,
      (cmd) => this.handleCommandFinished(cmd),
      (cmd) => this.onCommandStarted(cmd)
    );
    // Claude Code titles the terminal with a topic for its conversation.
    this.term.onTitleChange((title) => this.onTitleChange(title));
    // Debounced, not a raw write -- but without this, workspace.json only
    // picks up a fresh cwd whenever Obsidian happens to re-serialize the
    // layout for its own reasons (pane changes, etc.), which a terminal
    // session cd'ing around never triggers on its own. Without it, a
    // restart resumes wherever the shell happened to be at the *last*
    // incidental layout save, not the cwd the user actually left it in.
    this.cwdTracker = new CwdTracker(this.term, () => this.app.workspace.requestSaveLayout());

    // Desktop notifications a program asks for (OSC 9, OSC 777): a long
    // build's `printf '\e]9;done\a'`, or another agent CLI's own.
    const term = this.term;
    this.oscNotifyHandlers = [9, 777].map((ident) =>
      registerOscHandlerSafe(term, ident, (data) => {
        const notification = parseOscNotification(ident, data);
        if (notification) this.plugin.notifier.fromTerminal(this.token, notification.title, notification.body);
        return true;
      })
    );

    // Registered after cwdTracker: relative paths in output are resolved
    // against the shell's live cwd, which is what that tracker holds.
    this.terminalLinks = registerTerminalLinks(this.term, {
      app: this.app,
      getCwd: () => this.cwdTracker?.getCwd() ?? this.restoredCwd,
      getVaultBasePath: () => this.plugin.getVaultBasePath(),
      onTabOpened: (leaf) => {
        this.plugin.groups.addTabToGroup(leaf, this.groupIdValue);
        const file = (leaf.getViewState().state as { file?: unknown } | undefined)?.file;
        if (typeof file === "string") this.markNotesTold([file]);
      },
      terminusBrowser: () => this.plugin.terminusBrowserLinks(),
    });

    this.plugin.reviewServer.register(this.token, {
      onChangeApplied: (payload) => this.onChangeApplied(payload),
      onShellCommand: (payload) => this.onShellCommand(payload),
      onTurnEnd: (payload) => this.onTurnEnd(payload),
      onNeedsAttention: (payload) => this.onNeedsAttention(payload),
      onSessionEvent: (payload) => this.onSessionEvent(payload),
    });

    await this.startPty();

    this.wikiLinkAutocomplete = new WikiLinkAutocomplete({
      app: this.app,
      term: this.term,
      xtermContainer,
      getVaultBasePath: () => this.plugin.getVaultBasePath(),
      getInsertFormat: () => this.plugin.settings.wikiLinkInsertFormat,
      onInsert: (text, file) => {
        this.pty?.write(text);
        this.offerNotes([file.path]);
      },
      onPassthrough: (text) => this.pty?.write(text),
    });
    this.term.onData((data) => {
      this.noteAnswerKey(data);
      this.wikiLinkAutocomplete?.handleData(data);
    });
    this.term.onResize(({ cols, rows }) => this.pty?.resize(cols, rows));

    // xterm.js's default key handling sends the same \r for Shift+Enter as
    // for plain Enter (evaluateKeyboardEvent only special-cases Alt+Enter,
    // not Shift) -- there's no escape sequence distinguishing them without a
    // protocol the pty helper's shell won't speak (kitty keyboard protocol,
    // CSI u). Readline-style multiline prompts (e.g. Claude Code's own CLI)
    // instead recognize a literal \n written directly as "insert newline"
    // vs \r's "submit", so intercept Shift+Enter here and send \n instead of
    // letting it fall through to xterm's default \r.
    this.term.attachCustomKeyEventHandler((event) => {
      if (
        event.type === "keydown" &&
        event.key === "Enter" &&
        event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        this.pty?.write("\n");
        return false;
      }
      return true;
    });

    // Obsidian's own ItemView.onResize() only fires for layout changes it
    // recognizes as a leaf resize (e.g. a full window resize) -- it's not
    // reliable for every actual size change of this container (sidebar
    // toggles, other panels opening/closing, etc.), which lets the PTY's
    // idea of cols/rows silently drift from what's really on screen. A
    // ResizeObserver watches the container element itself, so it catches
    // every real size change regardless of cause.
    this.resizeObserver = new ResizeObserver(() => this.fitAddon?.fit());
    this.resizeObserver.observe(xtermContainer);

    xtermContainer.addEventListener("dragover", (evt) => evt.preventDefault());
    xtermContainer.addEventListener("drop", (evt) => this.handleDrop(evt));

    this.mountActivityIndicator(xtermContainer);
    this.noteOffer = new NoteOfferChip(xtermContainer, {
      onAdd: (paths) => this.addOfferedNotes(paths),
      refocus: () => this.term?.focus(),
    });

    this.addAction("pencil", "Rename terminal", () => void this.promptRename());
    this.addAction("palette", "Set terminal color", (evt) =>
      openTerminalColorPicker(evt.currentTarget as HTMLElement, this.color, (color) => this.setColor(color))
    );

    // setState() may have already run (restoring a saved name/color) before
    // this point -- apply it now that the container/leaf are actually
    // ready, rather than relying on setState's own timing.
    this.refreshIdentity();
  }

  /**
   * xterm's default DOM renderer paints every character with the font,
   * including block elements (U+2580-259F) -- and font block glyphs
   * essentially never fill the em box exactly, so vertically-stacked blocks
   * (Claude Code's startup logo) show hairline gaps between rows. The
   * WebGL/canvas renderers instead honour the `customGlyphs` option (on by
   * default), drawing those characters geometrically so they span the full
   * cell and adjacent rows meet seamlessly. xterm's own typings spell this
   * out: "this doesn't work with the DOM renderer". WebGL is also markedly
   * faster for the full-screen redraw churn a TUI like Claude Code
   * generates.
   *
   * Failure here is never fatal: a GPU context can be refused up front
   * (blocklisted driver, Electron software rendering) or lost later
   * (backgrounding, driver reset). Either way we dispose and let xterm fall
   * back to the DOM renderer -- the logo gaps come back, nothing breaks.
   */
  private loadWebglRenderer(): void {
    if (!this.term) return;
    try {
      const webgl = new WebglAddon();
      // Fires when the GPU drops the context out from under us. Without
      // disposing, the terminal keeps "rendering" to a dead context and
      // goes blank; disposing hands rendering back to the DOM renderer.
      webgl.onContextLoss(() => {
        webgl.dispose();
        if (this.webglAddon === webgl) this.webglAddon = null;
      });
      this.term.loadAddon(webgl);
      this.webglAddon = webgl;
    } catch (err) {
      // Thrown synchronously when WebGL2 isn't available at all.
      console.warn("Terminus: WebGL renderer unavailable, using DOM renderer", err);
      this.webglAddon = null;
    }
  }

  /**
   * "Claude is editing X" chip. The Pending Changes panel is deliberately
   * debounced so it doesn't steal focus mid-turn (see main.ts) -- which
   * leaves a gap where a long multi-file turn is running and nothing on
   * screen says so. This fills that gap without touching the non-blocking
   * design.
   *
   * Floats in the bottom-right of the terminal itself, not up in the view
   * header: it's a "right now" signal, and the header is the one part of a
   * terminal pane nobody is looking at -- eyes are on the prompt at the
   * bottom, which is also where Claude's own input box is. Bottom-*right*
   * because the prompt's own text grows from the left.
   *
   * An overlay rather than a strip below the terminal: a strip that appears
   * and disappears would resize the PTY mid-turn (reflowing Claude's TUI
   * every time a turn starts), and one that's always there to avoid that
   * would cost a row of terminal height permanently, for something that's
   * blank most of the time.
   */
  private mountActivityIndicator(xtermContainer: HTMLElement): void {
    const el = xtermContainer.createDiv({ cls: "terminus-activity" });
    el.createSpan({ cls: "terminus-activity-dot" });
    this.activityLabelEl = el.createSpan({ cls: "terminus-activity-label" });
    el.addEventListener("click", () => void this.plugin.revealReviewView());
    this.activityEl = el;
    this.refreshActivityColor();
  }

  /** Called once per file this terminal's hook reports, before the write
   *  lands -- so the name shown is the file being written, not one already
   *  finished ("editing", never "edited"). */
  private noteActivity(filePath: string): void {
    if (!this.activityEl || !this.activityLabelEl) return;
    this.activityFiles.add(filePath);

    const names = [...this.activityFiles];
    const only = names.length === 1 ? names[0] : undefined;
    const label = only ? middleTruncate(pathBasename(only)) : `${names.length} files`;
    this.activityLabelEl.setText(label);
    // Full paths on hover -- the chip itself only ever shows basenames.
    this.activityEl.setAttribute("aria-label", names.join("\n"));
    this.activityEl.addClass("is-active");

    // Refreshed on every write rather than set once, so the backstop always
    // measures from the *last* file a turn touched. onTurnEnd() is what
    // actually clears this in the normal case.
    if (this.activityTimer !== null) window.clearTimeout(this.activityTimer);
    this.activityTimer = window.setTimeout(() => this.clearActivity(), ACTIVITY_FALLBACK_MS);
  }

  /** Fires from the Stop hook when Claude finishes its turn in this
   *  terminal. Clears immediately rather than after a grace period: Stop
   *  lands only once Claude has written its closing message, which is well
   *  past the debounced Pending Changes reveal the chip needs to outlast
   *  (see main.ts), so there's nothing left to stay up for. */
  private onTurnEnd(payload: StopHookPayload | undefined): void {
    this.endTurn(payload?.last_assistant_message, sessionIdentity(payload), false, payload?.prompt_id);
    if (this.plugin.tracksSubagents) {
      this.plugin.agentSessionStore.backgroundTasksReported(this.token, payload?.background_tasks, true);
    }
  }

  /** Stop, or the lead's StopFailure (Multi-agent only): either way the turn
   *  is over and no Stop is coming. */
  private endTurn(message: string | undefined, identity: ReturnType<typeof sessionIdentity>, failed: boolean, promptId?: string): void {
    this.clearActivity();
    this.clearPendingAttention();
    // A Bash snapshot still waiting on a PostToolUse that never arrived --
    // the command was denied at the permission prompt, interrupted, or its
    // hook timed out -- is dead weight once the turn is over, and it holds
    // the full text of every file that command named. PostToolUse always
    // lands well before Stop, so nothing live is dropped here.
    this.shellSnapshots.clear();
    // In full, before the store's status change below can wake an agent
    // waiting on this turn: the store keeps only a preview.
    this.plugin.agentApi.recordResult(this.token, message);
    if (failed) this.plugin.agentSessionStore.turnFailed(this.token, message, identity, Date.now(), promptId);
    else this.plugin.agentSessionStore.turnEnded(this.token, message, identity, Date.now(), false, promptId);
    void this.plugin.refreshUsage(this.token);
    // Watching the terminal as the turn ends counts as reading it, or a
    // minute later idle_prompt would flag a turn already being looked at.
    if (this.app.workspace.getActiveViewOfType(TerminalView) === this && document.hasFocus()) {
      this.plugin.agentSessionStore.seen(this.token);
    }
    void this.finishTurn(promptId);
  }

  /** A turn's after-the-fact work, in the order the later steps depend on:
   *  the branch (a turn can switch it), then the shell-change pass, then the
   *  session log -- whose entry for the turn records both. */
  private async finishTurn(promptId: string | undefined): Promise<void> {
    await this.readGitBranch();
    const shellChanges = await this.checkShellChanges();
    await this.plugin.sessionLog.appendTurn(this.token, promptId, shellChanges);
  }

  /** A key that answers an open prompt takes the session out of Needs
   *  attention (see AgentSessionStore.promptAnswered). Exact matches only:
   *  focusing or clicking the terminal can send escape sequences of its own
   *  (focus reports are ESC [ I), and those must not count as an answer. */
  private noteAnswerKey(data: string): void {
    const answer = data === "\x1b" || data === "\x03" ? "cancel" : data === "\r" || /^[1-9]$/.test(data) ? "proceed" : null;
    if (answer) this.plugin.agentSessionStore.promptAnswered(this.token, answer);
  }

  /** Reads the session folder's git branch for its inbox card -- at
   *  SessionStart and on Stop only, since a turn is what switches branches. */
  private async readGitBranch(): Promise<void> {
    if (this.plugin.experience !== "multi-agent" || !this.plugin.settings.multiAgent.showGitBranch) return;
    const cwd = this.plugin.agentSessionStore.get(this.token)?.cwd;
    if (!cwd) return;
    const branch = await getGitBranch(cwd);
    this.plugin.agentSessionStore.branchRead(this.token, branch);
    if (branch && this.groupIdValue) this.plugin.groupStore.autoName(this.groupIdValue, titleFromBranch(branch), "branch");
  }

  private get detectsShellChanges(): boolean {
    return this.plugin.settings.detectShellChanges;
  }

  /** The folders to ask git about: Claude's own working directory and the
   *  vault. Either can be outside the other -- a session run in `~/code/api`
   *  writes there and in the vault -- and a repository reached from both is
   *  scanned once, since readGitStatus resolves each to its root. */
  private shellScanDirs(): string[] {
    const dirs: string[] = [];
    const cwd = this.plugin.agentSessionStore.get(this.token)?.cwd;
    if (cwd) dirs.push(cwd);
    const vault = this.plugin.getVaultBasePath();
    if (!dirs.includes(vault)) dirs.push(vault);
    return dirs;
  }

  /** `git status` for each of those, keyed by the repository root so two
   *  folders in one repository collapse to a single entry. */
  private async readShellStatuses(): Promise<Map<string, GitStatus>> {
    const byRoot = new Map<string, GitStatus>();
    for (const dir of this.shellScanDirs()) {
      const status = await readGitStatus(dir);
      if (status && !byRoot.has(status.root)) byRoot.set(status.root, status);
    }
    return byRoot;
  }

  /** `git status` as this turn begins, to compare against at its end. Taken
   *  per turn rather than per session because that's what keeps the user's
   *  own edits out of the result: they happen between turns, while during
   *  one Claude is the only writer.
   *
   *  Best-effort by design: this read isn't awaited before Claude starts
   *  work, so an edit in the few milliseconds it takes lands in the
   *  baseline and goes unreported. Under-reporting is the right way to be
   *  wrong here -- the previous turn's closing snapshot is still in place
   *  as a fallback, and naming a file the user changed themselves would be
   *  worse than missing one. */
  private async takeShellBaseline(): Promise<void> {
    this.turnBaselines = this.detectsShellChanges ? await this.readShellStatuses() : new Map<string, GitStatus>();
  }

  /**
   * At a turn's end: the files whose git status changed during it that no
   * Edit/Write/NotebookEdit hook and no Bash snapshot accounted for. Those
   * are the ones written indirectly -- by a script, a formatter, a package
   * manager -- where the path never appears in the command, so there was
   * nothing for shellWrites.ts to snapshot ahead of time.
   *
   * Each one git can still supply a pre-turn baseline for becomes an
   * ordinary reviewable change, with a diff and Keep/Reject (see
   * changeFromShellEntry). The remainder -- a rename, a binary, a file
   * already dirty when the turn began -- is returned as a ShellChange: named
   * and openable, but honestly marked as having no reviewable before-state.
   *
   * That list carries across turns, since nothing resolves an entry the way
   * Accept/Reject resolves a pending change; an entry whose file is no
   * longer dirty at all (reverted, or committed) is dropped on the next
   * pass, so it cleans itself up.
   */
  private async checkShellChanges(): Promise<ShellChange[]> {
    if (!this.detectsShellChanges) {
      // Nothing will refresh the list again, so drop it rather than leave a
      // stale one describing a session it no longer matches.
      if (this.plugin.agentSessionStore.get(this.token)?.shellChanges.length) {
        this.plugin.agentSessionStore.shellChangesRead(this.token, []);
      }
      return [];
    }
    const after = await this.readShellStatuses();
    const baselines = this.turnBaselines;
    // The next turn measures from here, whatever this one found.
    this.turnBaselines = after;
    if (after.size === 0) return [];

    const session = this.plugin.agentSessionStore.get(this.token);
    if (!session) return [];
    const stillDirty = (filePath: string) => [...after.values()].some((status) => status.entries.has(filePath));
    const known = new Set(session.shellChanges.map((change) => change.filePath));
    const kept = session.shellChanges.filter((change) => stillDirty(change.filePath));
    const at = Date.now();
    // Only this turn's new ones are returned: the session log records what
    // each turn did, not the running list the card shows.
    const added: ShellChange[] = [];

    for (const [root, status] of after) {
      const baseline = baselines.get(root) ?? null;
      for (const entry of changedSince(baseline, status)) {
        if (this.hookedFiles.has(entry.filePath) || known.has(entry.filePath)) continue;
        // Terminus's own session-log note is a file that appears with no
        // edit hook behind it, which is this pass's definition of an
        // indirect write; it must not report the plugin's own bookkeeping
        // as Claude's work.
        if (this.plugin.sessionLog.ownsPath(entry.filePath)) continue;
        // Already dirty when the turn began, so HEAD is not what the file
        // looked like before Claude touched it and no exact revert exists.
        const wasClean = !baseline?.entries.has(entry.filePath);
        const diff = wasClean ? await this.changeFromShellEntry(root, entry) : null;
        if (diff) {
          this.recordFileChange(diff, this.shellPayload(), false);
          continue;
        }
        added.push({ filePath: entry.filePath, status: entry.status, at });
      }
    }

    this.plugin.agentSessionStore.shellChangesRead(this.token, [...kept, ...added]);
    return added;
  }

  /**
   * A reviewable diff for one git-reported file, or null when its pre-turn
   * content can't be established exactly. Only ever called for a file that
   * was clean at the turn's baseline, which is what makes HEAD the right
   * before-state (see readGitFileAtHead).
   */
  private async changeFromShellEntry(root: string, entry: GitStatusEntry): Promise<DiffResult | null> {
    // A rename's before/after pairing isn't reconstructed; treating one as a
    // create plus a delete would offer a Reject that loses the file.
    if (isRenameOrCopy(entry.status)) return null;

    const current = await readReviewableText(entry.filePath);
    if (current === undefined) return null;

    // New in this turn: HEAD has no copy, so the before-state is "didn't
    // exist" and a Reject deletes it.
    if (isNewFile(entry.status)) {
      if (current === null) return null; // created and already gone again
      return { filePath: entry.filePath, oldText: "", newText: current, existedBefore: false, revertText: "" };
    }

    const before = await readGitFileAtHead(root, entry.filePath);
    if (before === null) return null;
    const newText = current ?? "";
    if (before === newText) return null;
    return { filePath: entry.filePath, oldText: before, newText, existedBefore: true, revertText: before };
  }

  /** The payload a git-detected change is recorded under. There is no hook
   *  behind one, so it carries the session's own fields and an empty command
   *  -- enough for the store, the action log and the session log, all of
   *  which only read the tool name and the session identity. */
  private shellPayload(): BashToolHookPayload {
    const session = this.plugin.agentSessionStore.get(this.token);
    return {
      session_id: session?.sessionId ?? "",
      transcript_path: session?.transcriptPath ?? "",
      cwd: session?.cwd ?? this.plugin.getVaultBasePath(),
      prompt_id: session?.turns[session.turns.length - 1]?.promptId ?? "",
      permission_mode: "",
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_use_id: "",
      tool_input: { command: "" },
    };
  }

  /** Fires from the Notification hook -- Claude needs this terminal's
   *  permission, or has been sitting idle waiting on input. Either way,
   *  this is the one signal that says "a human needs to look here", so any
   *  firing raises the dot regardless of which of the two it was. */
  private onNeedsAttention(payload: NotificationHookPayload | undefined): void {
    this.isPendingAttention = true;
    this.refreshPendingDot();
    this.plugin.agentSessionStore.needsAttention(this.token, payload?.notification_type, payload?.message, sessionIdentity(payload));
  }

  /** The group notes this session should know, or null when it's told
   *  nothing: the setting is off, it's Classic (no groups), or this is a
   *  helper terminal, which has its own task. A terminal in no group knows
   *  no notes, so moving one out of its group tells Claude they're gone. */
  private groupNotesForClaude(): readonly string[] | null {
    return this.toldAnything() ? this.plugin.groupStore.notesOf(this.groupIdValue) : null;
  }

  /** The files this session should ignore, on the same terms. */
  private groupIgnoredForClaude(): readonly string[] | null {
    return this.toldAnything() ? this.plugin.groupStore.ignoredOf(this.groupIdValue) : null;
  }

  private toldAnything(): boolean {
    const { plugin } = this;
    return plugin.experience === "multi-agent" && plugin.settings.multiAgent.tellClaudeGroupNotes && this.agentDepth === 0;
  }

  /** What this terminal's Claude session was last told about its group's
   *  notes, or null when it hasn't been told anything. */
  get notesToldToClaude(): readonly string[] | null {
    return this.toldNotes;
  }

  /** Likewise for the files it was asked to ignore. */
  get ignoredToldToClaude(): readonly string[] | null {
    return this.toldIgnored;
  }

  /** Records what the session now knows and has the sidebar redraw its
   *  "adding"/"removing" marks, which the session store's own change
   *  (fired earlier in the same hook) didn't see. */
  private setToldNotes(notes: readonly string[] | null): void {
    const before = this.toldNotes;
    this.toldNotes = notes ? [...notes] : null;
    // Most prompts change nothing (and in Classic it's always null): no redraw then.
    if (!sameList(before, notes)) this.plugin.refreshTerminusViews();
  }

  private setToldIgnored(ignored: readonly string[] | null): void {
    const before = this.toldIgnored;
    this.toldIgnored = ignored ? [...ignored] : null;
    if (!sameList(before, ignored)) this.plugin.refreshTerminusViews();
  }

  /** SessionStart: the whole lists, which the session now knows. */
  private groupNotesAtStart(cwd: string): string | null {
    const current = this.groupNotesForClaude();
    const ignored = this.groupIgnoredForClaude();
    this.setToldNotes(current);
    this.setToldIgnored(ignored);
    const display = notePathDisplay(this.plugin.getVaultBasePath(), cwd);
    return joinContext(current && composeNotesContext(current, display), ignored && composeIgnoredContext(ignored, display));
  }

  /** UserPromptSubmit: what changed since the session was last told, or the
   *  whole lists if it never was (it was running before Terminus loaded, or
   *  the setting was off). */
  private groupNotesUpdate(cwd: string): string | null {
    const current = this.groupNotesForClaude();
    const ignored = this.groupIgnoredForClaude();
    const told = this.toldNotes;
    const toldIgnored = this.toldIgnored;
    this.setToldNotes(current);
    this.setToldIgnored(ignored);
    if (!current || !ignored) return null;
    const display = notePathDisplay(this.plugin.getVaultBasePath(), cwd);
    return joinContext(
      told === null ? composeNotesContext(current, display) : composeNotesDelta(told, current, display),
      toldIgnored === null ? composeIgnoredContext(ignored, display) : composeIgnoredDelta(toldIgnored, ignored, display)
    );
  }

  /** Notes this terminal's session opened itself (a link Claude printed, the
   *  diff of its own change) joined the group because of it: the session
   *  already knows them, so they aren't announced back to it. Other sessions
   *  in the group still hear about them. */
  markNotesTold(paths: readonly string[]): void {
    const current = this.groupNotesForClaude();
    const told = this.toldNotes;
    if (!current || told === null) return;
    const known = paths.filter((path) => current.includes(path) && !told.includes(path));
    if (known.length > 0) this.setToldNotes([...told, ...known]);
  }

  /**
   * Files the user just handed this terminal's Claude session (dropped on
   * it, or picked with `[[`): offers to add the ones that aren't in its
   * Terminus group yet, or, for a terminal in no group, to start one with
   * them, since a group is how a session is told its files. Only while
   * Claude is running here, in Multi-agent; a file is offered once per
   * session.
   */
  private offerNotes(entries: readonly string[]): void {
    if (this.plugin.experience !== "multi-agent" || !this.noteOffer || this.agentDepth > 0) return;
    if (!this.plugin.agentSessionStore.get(this.token)?.running) return;
    const group = this.groupIdValue ? this.plugin.groupStore.get(this.groupIdValue) : undefined;
    const paths = notesToOffer(entries, group?.notes ?? [], this.offeredNotes, this.noteOffer.showing);
    if (paths.length === 0) return;
    for (const path of paths) this.offeredNotes.add(path);
    this.noteOffer.show(
      paths.map((path) => ({ path, name: entryName(path) })),
      group?.name ?? null,
      group?.color ?? null
    );
  }

  /** "Add" on the offer, or "Start group" in a terminal in none. This
   *  session already has the files in its prompt, so they aren't announced
   *  back to it; the group's other sessions hear about them with their next
   *  message. Resolves to the group's name. */
  private async addOfferedNotes(paths: string[]): Promise<string | null> {
    let groupId = this.groupIdValue;
    if (!groupId || !this.plugin.groupStore.get(groupId)) {
      groupId = (await this.plugin.groups.createGroup([this])).id;
    }
    this.plugin.groupStore.addNotes(groupId, paths);
    this.markNotesTold(paths);
    return this.plugin.groupStore.get(groupId)?.name ?? null;
  }

  /** What this session read or edited in the vault, less what the user hid. */
  get claudeOpenedFiles(): OpenedFile[] {
    return [...this.opened.values()].filter((file) => !this.openedHidden.has(file.path));
  }

  /** "×" on a row of the group's "Claude also opened": gone until the
   *  session starts over. */
  hideOpened(path: string): void {
    if (this.openedHidden.has(path)) return;
    this.openedHidden.add(path);
    this.plugin.groups.claudeOpenedChanged();
  }

  /** Records a file the session read or edited, if it's a vault file.
   *  Multi-agent only: the list is shown on a group. A repeat read only
   *  moves the file up the list, so it redraws nothing. */
  private noteOpened(absolutePath: string, kind: OpenedKind): void {
    if (this.plugin.experience !== "multi-agent") return;
    const relative = this.vaultPathOf(absolutePath);
    if (relative === null || !(this.app.vault.getAbstractFileByPath(relative) instanceof TFile)) return;
    const before = this.opened.get(relative);
    recordOpened(this.opened, relative, kind, Date.now());
    if (before?.kind !== this.opened.get(relative)?.kind) this.plugin.groups.claudeOpenedChanged();
  }

  /** The Read hook: refuses a file the group's sessions are to ignore,
   *  counting it on the entry that ignores it for the sidebar. Null lets
   *  the read go ahead. */
  private refuseIgnoredRead(absolutePath: string, cwd: string): string | null {
    const ignored = this.groupIgnoredForClaude() ?? [];
    if (ignored.length === 0) return null;
    const path = this.vaultPathOf(absolutePath);
    const files = this.plugin.groupStore.notesOf(this.groupIdValue);
    const denial = ignoredReadDenial(path, files, ignored, notePathDisplay(this.plugin.getVaultBasePath(), cwd));
    if (denial !== null && path !== null) {
      const entry = closestEntry(ignored, path) ?? path;
      this.refusedReads.set(entry, (this.refusedReads.get(entry) ?? 0) + 1);
      this.plugin.groups.claudeOpenedChanged();
    }
    return denial;
  }

  /** How many reads under an ignored entry this session had refused. */
  refusedReadsOf(entry: string): number {
    return this.refusedReads.get(entry) ?? 0;
  }

  /** Every vault file this session read or edited, the hidden ones too:
   *  what's in its conversation. */
  get openedPaths(): string[] {
    return [...this.opened.keys()];
  }

  /** A path a hook reported, as a vault path, or null when it's outside
   *  the vault. */
  private vaultPathOf(absolutePath: string): string | null {
    const relative = pathRelative(this.plugin.getVaultBasePath(), absolutePath);
    return relative.startsWith("..") || pathIsAbsolute(relative) ? null : relative.split("\\").join("/");
  }

  /** SessionStart / SessionEnd / UserPromptSubmit, and the subagent events.
   *  SessionStart and UserPromptSubmit are installed in both experiences
   *  (indirect-write detection needs its reset and its turn-start signal);
   *  the rest arrive only while Multi-agent has those hooks installed.
   *  Subagent events are dropped once tracking is off, since a session
   *  started earlier keeps sending them. */
  private onSessionEvent(payload: SessionEventHookPayload): string | null {
    const store = this.plugin.agentSessionStore;
    const identity = sessionIdentity(payload);
    switch (payload.hook_event_name) {
      case "SessionStart":
        store.sessionStarted(this.token, identity, payload.agent_type);
        // A new Claude session (a /clear included) starts the shell-change
        // tracking over, matching the store's own clean slate.
        this.hookedFiles.clear();
        this.shellSnapshots.clear();
        this.turnBaselines.clear();
        // Nor been handed any notes.
        this.offeredNotes.clear();
        this.noteOffer?.hide();
        this.refusedReads.clear();
        // The new session hasn't opened anything yet.
        if (this.opened.size > 0 || this.openedHidden.size > 0) {
          this.opened.clear();
          this.openedHidden.clear();
          this.plugin.groups.claudeOpenedChanged();
        }
        this.plugin.sessionLog.sessionStarted(this.token, payload.session_id);
        this.rememberClaudeSession(payload.session_id, payload.cwd);
        this.typePendingPrompt();
        void this.readGitBranch();
        // A resumed session's transcript already has usage in it.
        void this.plugin.refreshUsage(this.token);
        return joinContext(
          sessionStartContext(this.plugin.agentControlActive, this.plugin.settings.agentControl.proactiveDelegation, this.agentDepth, this.plugin.settings.agentControl.maxOpenedTerminals),
          this.groupNotesAtStart(payload.cwd)
        );
      case "UserPromptSubmit":
        store.promptSubmitted(this.token, identity, payload.prompt, payload.prompt_id);
        // A page in the Terminus browser this session is working on shows
        // its companion from the start of the turn.
        this.plugin.agentBrowser.turnStarted(this.token, payload.prompt);
        void this.takeShellBaseline();
        // The first prompt sent in a group names it, unless something
        // stronger (a linked note, the user) already has.
        if (this.groupIdValue) this.plugin.groupStore.autoName(this.groupIdValue, titleFromPrompt(payload.prompt), "prompt");
        void this.plugin.refreshUsage(this.token);
        return this.groupNotesUpdate(payload.cwd);
      case "SessionEnd":
        store.sessionEnded(this.token);
        // Nothing is listening for note changes any more, so none is
        // "adding" or "removing" on its account. A /clear's SessionStart
        // follows at once with the full list.
        this.setToldNotes(null);
        this.setToldIgnored(null);
        if (SESSION_DONE_REASONS.has(payload.reason)) this.rememberClaudeSession(null, null);
        break;
      case "PostToolUse":
        this.noteOpened(payload.tool_input.file_path, "read");
        break;
      case "PreToolUse":
        if (payload.tool_name === "Read") return this.refuseIgnoredRead(payload.tool_input.file_path, payload.cwd);
        if (this.plugin.tracksSubagents) {
          store.agentLaunched(this.token, payload.tool_input.description, payload.tool_input.subagent_type, payload.tool_input.name);
        }
        break;
      case "SubagentStart":
        if (this.plugin.tracksSubagents) store.subagentStarted(this.token, payload.agent_id, payload.agent_type, identity);
        break;
      case "SubagentStop":
        if (!this.plugin.tracksSubagents) break;
        store.subagentEnded(
          this.token,
          {
            agentId: payload.agent_id,
            agentType: payload.agent_type,
            outcome: "done",
            lastMessage: payload.last_assistant_message,
            transcriptPath: payload.agent_transcript_path,
            description: payload.background_tasks?.find((task) => task.id === payload.agent_id)?.description,
          },
          identity
        );
        store.backgroundTasksReported(this.token, payload.background_tasks, false);
        void this.plugin.refreshUsage(this.token);
        break;
      case "StopFailure":
        if (!payload.agent_id) {
          // Prefer the readable message; the code ("model_not_found") is
          // the fallback. The turn's id is asked for here, before the store
          // closes it: a StopFailure has not been confirmed to carry one,
          // and without it the session log cannot tell which turn's edits
          // to write out -- they went unclaimed and were flushed at the end
          // of the note as a phantom unfinished turn.
          const promptId = payload.prompt_id ?? store.openTurnId(this.token);
          this.endTurn(payload.last_assistant_message || payload.error, identity, true, promptId);
        } else if (this.plugin.tracksSubagents) {
          store.subagentEnded(
            this.token,
            {
              agentId: payload.agent_id,
              agentType: payload.agent_type ?? "",
              outcome: "failed",
              error: payload.last_assistant_message || payload.error,
            },
            identity
          );
          void this.plugin.refreshUsage(this.token);
        }
        break;
    }
    return null;
  }

  private clearPendingAttention(): void {
    if (!this.isPendingAttention) return;
    this.isPendingAttention = false;
    this.refreshPendingDot();
  }

  private refreshPendingDot(): void {
    refreshTabPendingDot(this.leaf, this.isPendingAttention);
  }

  private clearActivity(): void {
    if (this.activityTimer !== null) {
      window.clearTimeout(this.activityTimer);
      this.activityTimer = null;
    }
    this.activityFiles.clear();
    this.activityEl?.removeClass("is-active");
  }

  /** The dot carries this terminal's own color, matching the tab strip and
   *  the Pending Changes group edge, so it's obvious which session is busy
   *  when several are running. Falls back to the vault accent. */
  private refreshActivityColor(): void {
    this.activityEl?.setCssProps({
      "--terminus-activity-color": this.effectiveColor ?? "var(--interactive-accent)",
    });
  }

  private async promptRename(): Promise<void> {
    const name = await RenameTerminalModal.prompt(this.app, this.getDisplayText());
    this.customName = name;
    this.refreshIdentity();
  }

  private setColor(color: string | null): void {
    this.color = color;
    this.refreshIdentity();
    this.refreshActivityColor();
  }

  private refreshIdentity(): void {
    refreshTabHeader(this.leaf, this.effectiveColor);
    refreshPaneTitle(this, this.getDisplayText());
    this.plugin.refreshTerminusViews();
  }

  /**
   * Puts text on the terminal's input line without submitting it -- the
   * user reads, edits and presses Enter, as with "Suggest a fix". Written
   * raw: Claude Code's input takes \n as a new line and only \r as Enter
   * (so every \r is dropped), and shows raw text in full, where a
   * bracketed paste would collapse to "[Pasted text]" (both checked against
   * 2.1.296, up to 60 lines).
   */
  typeIntoInput(text: string): boolean {
    if (!this.pty) return false;
    this.pty.write(text.replace(/\r/g, ""));
    return true;
  }

  /** Presses Enter in the terminal: submits what's in Claude's input line.
   *  Only for something the user asked to send (the inbox's "Send now"). */
  submitInput(): boolean {
    if (!this.pty) return false;
    this.pty.write("\r");
    return true;
  }

  /** Types the launch prompt once Claude's session has started (its
   *  SessionStart hook, Multi-agent only). The input box takes text right
   *  away (checked against 2.1.296); the short wait is a margin. Never on a
   *  timer alone: before the session starts, typed text could answer
   *  Claude's folder-trust prompt instead. */
  private typePendingPrompt(): void {
    const prompt = this.pendingPrompt;
    if (!prompt) return;
    const submit = this.submitPendingPrompt;
    this.pendingPrompt = null;
    this.submitPendingPrompt = false;
    window.setTimeout(() => {
      if (!this.typeIntoInput(prompt) || !submit) return;
      // A long prompt takes Claude a moment to take in; an Enter that
      // arrives while it still is can be lost (seen with several sessions
      // starting at once). So the wait grows with the prompt, and if no
      // turn has started a little later, Enter is pressed once more.
      window.setTimeout(() => this.submitInput(), submitDelay(prompt));
      window.setTimeout(() => {
        // Only while no turn has ever started and nothing is waiting on
        // the user: an Enter must never answer a permission prompt.
        const session = this.plugin.agentSessionStore.get(this.token);
        if (session && session.status === "idle" && session.turnStartedAt === null && session.lastTurnEndedAt === null) this.submitInput();
      }, submitDelay(prompt) + 3000);
    }, 300);
  }

  /** The id the agent API shows for this terminal ("t3"). Not a secret,
   *  unlike the token; unique while Obsidian runs. */
  get publicId(): string {
    return `t${this.terminalNumber}`;
  }

  /** The terminal's text, oldest first, with lines the terminal wrapped
   *  joined back into the line the program wrote. The active buffer: a
   *  full-screen program (Claude Code's TUI) shows its own screen there. */
  readLines(): string[] {
    const buffer = this.term?.buffer.active;
    if (!buffer) return [];
    const lines: string[] = [];
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines;
  }

  /** The folder the shell is in now, as far as shell integration says. */
  get shellCwd(): string | null {
    return this.cwdTracker?.getCwd() ?? this.restoredCwd ?? this.spawnCwd;
  }

  /** Types a command line and presses Enter (agent API `run`). */
  runCommand(command: string): boolean {
    if (!this.pty) return false;
    this.pty.write(`${command.replace(/[\r\n]+/g, " ")}\r`);
    return true;
  }

  get agentDepth(): number {
    return this.agentDepthValue;
  }

  /** From the agent API when an agent opens this terminal. Only ever
   *  raises the depth, and saves the layout at once so a crash can't
   *  lose it. */
  markOpenedByAgent(depth: number): void {
    if (depth <= this.agentDepthValue) return;
    this.agentDepthValue = depth;
    this.app.workspace.requestSaveLayout();
  }

  /** The hook/review token: how the Agent inbox matches sessions and
   *  pending changes to this terminal. */
  get hookToken(): string {
    return this.token;
  }

  /** The tab's right-click and ⋯ menus get the move items (Multi-agent),
   *  the same ones every group menu uses (see groupMenus.ts). */
  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    if (this.plugin.experience !== "multi-agent") return;
    menu.addSeparator();
    addForkItem(menu, this.plugin, this);
    addDelegateItem(menu, this.plugin, this);
    addMoveItems(menu, this.plugin, { terminals: [this] }, undefined, "obsidian");
  }

  /** Its own colour tag, else its group's (Multi-agent). */
  get effectiveColor(): string | null {
    if (this.color) return this.color;
    if (this.plugin.experience !== "multi-agent") return null;
    return this.plugin.groupStore.get(this.groupIdValue)?.color ?? null;
  }

  get groupId(): string | null {
    return this.groupIdValue;
  }

  /** Moves this terminal into a group, or (null) out of any. Callers tidy
   *  up a group left empty (see main.ts moveTerminals). */
  setGroup(groupId: string | null): void {
    if (groupId === this.groupIdValue) return;
    this.groupIdValue = groupId;
    // Obsidian saves the layout on its own schedule; ask for it now so the
    // new group survives a quit soon after.
    this.app.workspace.requestSaveLayout();
    this.refreshIdentity();
    this.refreshActivityColor();
  }

  /** Re-applies colour after a group's colour changes or the experience
   *  switches. */
  refreshGroupColor(): void {
    this.refreshIdentity();
    this.refreshActivityColor();
  }

  /** Inserts a dropped file's absolute path into the terminal's input line
   *  (typed, not executed -- same "propose, don't run" principle as the
   *  suggested-fix flow). Handles both an OS-level drag (Finder/Explorer,
   *  giving real files resolved via getOsFilePath()) and Obsidian's own
   *  internal vault-file drag (which carries a vault-relative path as
   *  plain text, not a real File). */
  private handleDrop(evt: DragEvent): void {
    evt.preventDefault();
    const dataTransfer = evt.dataTransfer;
    if (!dataTransfer) return;

    const osFile = dataTransfer.files[0];
    const osFilePath = osFile && getOsFilePath(osFile);
    if (osFilePath) {
      this.pty?.write(shellQuoteIfNeeded(osFilePath));
      return;
    }

    // Vault files or folders, from the file explorer or a tab: their
    // paths, and the offer to add them to this terminal's group.
    const dragged = draggedVaultItems(this.app, evt);
    if (dragged.length > 0) {
      const base = this.plugin.getVaultBasePath();
      this.pty?.write(dragged.map((item) => shellQuoteIfNeeded(pathJoin(base, item.path))).join(" "));
      this.offerNotes(dragged.map(itemEntry).filter((entry): entry is string => entry !== null));
      return;
    }

    const text = dataTransfer.getData("text/plain").trim();
    if (!text) return;

    const uriPath = parseObsidianFileUri(text);
    const vaultPath = uriPath ?? text;
    // getFirstLinkpathDest as the fallback, because the obsidian://open
    // deep link a dragged file carries spells its target the way a
    // wiki-link does -- extension omitted ("docs/competitive-landscape",
    // not "docs/competitive-landscape.md"). getAbstractFileByPath needs the
    // literal on-disk path and so misses every time, which is what used to
    // drop the whole thing through to the raw-text fallback below and type
    // the deep link itself into the shell. getFirstLinkpathDest is the API
    // that resolves that extension-less form, and its result carries the
    // real path -- which is what gets joined, rather than the link text.
    const resolved =
      this.app.vault.getAbstractFileByPath(vaultPath) ??
      this.app.metadataCache.getFirstLinkpathDest(vaultPath, "");
    if (resolved) {
      this.pty?.write(shellQuoteIfNeeded(pathJoin(this.plugin.getVaultBasePath(), resolved.path)));
      return;
    }

    // An unresolvable deep link is not something to paste verbatim -- the
    // URI is never a valid argument to anything the shell might run.
    if (uriPath) {
      new Notice(`Terminus: couldn't resolve the dragged file (${uriPath}) to a path in this vault.`);
      return;
    }
    this.pty?.write(shellQuoteIfNeeded(text));
  }

  async onClose(): Promise<void> {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.fontLoadingDoneHandler) {
      activeDocument.fonts?.removeEventListener("loadingdone", this.fontLoadingDoneHandler);
      this.fontLoadingDoneHandler = null;
    }
    if (this.fontRemeasureTimer !== null) {
      window.clearTimeout(this.fontRemeasureTimer);
      this.fontRemeasureTimer = null;
    }
    this.clearActivity();
    this.activityEl = null;
    this.noteOffer?.dispose();
    this.noteOffer = null;
    this.activityLabelEl = null;
    // Explicitly before term.dispose() -- the addon holds a GPU context and
    // textures that shouldn't wait on GC, and closing terminals repeatedly
    // would otherwise pile up live WebGL contexts (browsers cap these).
    this.webglAddon?.dispose();
    this.webglAddon = null;
    this.plugin.reviewServer.unregister(this.token);
    for (const handler of this.oscNotifyHandlers) handler.dispose();
    this.oscNotifyHandlers = [];
    // Closing the terminal ends its session even if SessionEnd never comes.
    this.plugin.agentSessionStore.sessionEnded(this.token);
    this.plugin.groups.onTerminalClosed();
    this.pty?.kill();
    this.commandTracker?.dispose();

    // Captured before disposal so "Rescue closed terminal" can bring the
    // transcript (and cwd) back later -- same content getState() would have
    // saved for a restart, just routed into the in-session buffer instead.
    this.plugin.closedTerminals.push({
      displayText: this.getDisplayText(),
      // Forced past the cache: this is the last chance to capture this
      // session, so it has to be the real final buffer, not a snapshot from
      // up to SCROLLBACK_CACHE_TTL_MS ago.
      scrollback: this.serializeScrollback({ force: true }),
      cwd: this.cwdTracker?.getCwd() ?? this.restoredCwd,
      customName: this.customName,
      color: this.color,
      groupId: this.groupIdValue,
      closedAt: Date.now(),
    });

    this.cwdTracker?.dispose();
    this.terminalLinks?.dispose();
    this.terminalLinks = null;
    this.wikiLinkAutocomplete?.dispose();
    for (const decoration of this.failureBadges.values()) decoration.dispose();
    this.failureBadges.clear();
    this.clearCommandNameTimer();
    this.term?.dispose();
  }

  getState(): Record<string, unknown> {
    return {
      ...super.getState(),
      scrollback: this.serializeScrollback(),
      cwd: this.cwdTracker?.getCwd() ?? this.restoredCwd ?? undefined,
      customName: this.customName ?? undefined,
      color: this.color ?? undefined,
      groupId: this.groupIdValue ?? undefined,
      autoName: this.autoName ?? undefined,
      autoNameSource: this.autoNameSource ?? undefined,
      claudeSession: this.plugin.experience === "multi-agent" ? (this.claudeSession ?? undefined) : undefined,
      steerQueue: this.plugin.experience === "multi-agent" && this.plugin.steerQueue.listFor(this.token).length > 0 ? this.plugin.steerQueue.texts(this.token) : undefined,
      agentDepth: this.agentDepthValue > 0 ? this.agentDepthValue : undefined,
    };
  }

  /** Saves (or, with null, forgets) the session to resume after a restart,
   *  and writes the layout now rather than whenever Obsidian next does: a
   *  crash between the two would otherwise lose it. */
  private rememberClaudeSession(id: string | null, cwd: string | null): void {
    const next = isSessionId(id) && cwd ? { id, cwd } : null;
    if (next?.id === this.claudeSession?.id && next?.cwd === this.claudeSession?.cwd) return;
    this.claudeSession = next;
    this.app.workspace.requestSaveLayout();
  }

  /**
   * A running program (Claude Code's own TUI included) can leave DEC
   * private modes switched on -- focus reporting, bracketed paste, mouse
   * tracking, the alternate screen buffer -- and SerializeAddon faithfully
   * re-emits whichever of those were active as part of its default output,
   * so replaying it would re-arm them in the restored terminal too. That's
   * fine when the *same* program keeps running, but a restore always spawns
   * a brand new plain shell with no idea any of that state exists. Left
   * armed, e.g. focus reporting, every later Obsidian pane/tab focus change
   * makes xterm.js write a raw `ESC[I`/`ESC[O` to that shell, which has no
   * handler for it and echoes the bytes back as literal garbage on the
   * input line -- the exact "^[[O%" corruption this fixes. Scrollback text
   * itself is still worth keeping (so the user sees prior output), just not
   * the mode/alt-buffer state that assumes the same program is still there.
   *
   * Serializing is O(cells) over a thousand lines of attribute-dense text, so
   * the result is memoized. An idle terminal (nothing written since the last
   * snapshot) reuses it indefinitely and costs nothing at all; a busy one --
   * Claude Code's TUI redraws its whole input box on every keystroke, so its
   * buffer is dirty essentially always -- is bounded to one serialization per
   * SCROLLBACK_CACHE_TTL_MS however many callers ask. `force` bypasses both,
   * for the one caller (onClose) that needs the true final state.
   */
  private serializeScrollback({ force = false }: { force?: boolean } = {}): string {
    const now = Date.now();
    const reusable = !this.bufferDirty || now - this.scrollbackCacheAt < SCROLLBACK_CACHE_TTL_MS;
    if (!force && this.scrollbackCache !== null && reusable) return this.scrollbackCache;

    this.scrollbackCache =
      this.serializeAddon?.serialize({
        scrollback: SCROLLBACK_PERSIST_LINES,
        excludeModes: true,
        excludeAltBuffer: true,
      }) ?? "";
    this.scrollbackCacheAt = now;
    this.bufferDirty = false;
    return this.scrollbackCache;
  }

  /** The single way anything in this view puts bytes on screen, so the
   *  scrollback cache above can never hand back a snapshot taken before a
   *  write it didn't hear about. */
  private writeToTerminal(data: string | Uint8Array): void {
    this.bufferDirty = true;
    this.term?.write(data);
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const typedState = state as {
      scrollback?: unknown;
      cwd?: unknown;
      customName?: unknown;
      color?: unknown;
      groupId?: unknown;
      autoName?: unknown;
      autoNameSource?: unknown;
      launch?: { command?: unknown; prompt?: unknown; submit?: unknown };
      claudeSession?: { id?: unknown; cwd?: unknown };
      steerQueue?: unknown;
      agentDepth?: unknown;
    } | null;
    const launch = typedState?.launch;
    if (launch && typeof launch.command === "string" && launch.command) {
      this.launch = {
        command: launch.command,
        prompt: typeof launch.prompt === "string" ? launch.prompt : undefined,
        submit: launch.submit === true,
      };
    }
    const scrollback = typedState?.scrollback;
    if (typeof scrollback === "string" && scrollback.length > 0) {
      if (this.term) {
        this.writeRestoredScrollback(scrollback);
      } else {
        // Terminal isn't constructed yet -- onOpen hasn't run, or hasn't
        // reached this point yet. Stash it; onOpen applies it once ready.
        this.restoredScrollback = scrollback;
      }
    }
    if (typeof typedState?.cwd === "string" && typedState.cwd.length > 0) {
      this.restoredCwd = typedState.cwd;
    }
    // customName/color are plain display fields (no PTY-spawn-time
    // dependency like cwd, no terminal-buffer dependency like scrollback),
    // so they're just assigned directly -- refreshIdentity() re-applies
    // them once onOpen's DOM/leaf actually exist, whichever order this
    // races with onOpen in.
    if (typeof typedState?.customName === "string" && typedState.customName.length > 0) {
      this.customName = typedState.customName;
    }
    if (typeof typedState?.autoName === "string" && typedState.autoName.length > 0) {
      this.autoName = typedState.autoName;
      this.autoNameSource = typedState.autoNameSource === "command" ? "command" : "claude";
    }
    if (typeof typedState?.color === "string" && typedState.color.length > 0) {
      this.color = typedState.color;
    }
    // Only before the shell is ready: setState can run again on a live
    // view, and that must never type a resume into it.
    const saved = typedState?.claudeSession;
    if (!this.startupDecided && !this.launch && isSessionId(saved?.id) && typeof saved?.cwd === "string" && saved.cwd) {
      this.claudeSession = { id: saved.id, cwd: saved.cwd };
      this.resumeOnStart = this.plugin.experience === "multi-agent" && this.plugin.settings.multiAgent.resumeSessions;
    }
    // Messages queued for this session when Obsidian last saved; restored
    // paused (see SteerQueueStore).
    const savedQueue = typedState?.steerQueue;
    if (Array.isArray(savedQueue) && this.plugin.steerQueue.listFor(this.token).length === 0) {
      this.plugin.steerQueue.restore(this.token, savedQueue.filter((text): text is string => typeof text === "string"));
    }
    // Never lowered: setState can run again on a live view.
    this.agentDepthValue = Math.max(this.agentDepthValue, savedDepth(typedState?.agentDepth));
    // A group that no longer exists leaves the terminal ungrouped.
    if (typeof typedState?.groupId === "string" && this.plugin.groupStore.get(typedState.groupId)) {
      this.groupIdValue = typedState.groupId;
    }
    this.refreshIdentity();
    await super.setState(state, result);
  }

  private applyRestoredScrollbackIfPending(): void {
    if (this.restoredScrollback) {
      this.writeRestoredScrollback(this.restoredScrollback);
      this.restoredScrollback = null;
    }
  }

  private writeRestoredScrollback(scrollback: string): void {
    if (this.scrollbackApplied || !this.term) return;
    this.scrollbackApplied = true;
    this.writeToTerminal(scrollback);
    // The restored buffer is from a shell process that no longer exists --
    // a fresh PTY is about to start. Mark the boundary so old output isn't
    // mistaken for continuing live output.
    this.writeToTerminal("\r\n\x1b[90m─── restored from previous session ───\x1b[0m\r\n");
  }

  applyFontSize(size: number): void {
    if (!this.term) return;
    this.term.options.fontSize = size;
    // Changing font size changes character cell metrics, so the terminal's
    // cols/rows need re-fitting -- and the PTY needs to know, or the shell's
    // idea of the window size will be stale (wrapping in the wrong place).
    this.fitAddon?.fit();
    this.pty?.resize(this.term.cols, this.term.rows);
  }

  applyFontFamily(): void {
    if (!this.term) return;
    const family = this.plugin.settings.fontFamilyOverride.trim() || resolveMonospaceFontStack();
    // xterm's options setter only fires its change event (which drives the
    // glyph-cell remeasure) when the new value differs from the current one
    // -- and `family` here is usually identical to what's already set, since
    // nothing about the resolved font string changes between pane-open and
    // fonts.ready. Toggling through an empty value first forces a real
    // inequality so the remeasure actually happens instead of silently
    // no-opping.
    this.term.options.fontFamily = "";
    this.term.options.fontFamily = family;
    this.fitAddon?.fit();
    this.pty?.resize(this.term.cols, this.term.rows);
  }

  applyCursorStyle(): void {
    if (!this.term) return;
    this.term.options.cursorStyle = this.plugin.settings.cursorStyle;
  }

  applyCursorBlink(): void {
    if (!this.term) return;
    this.term.options.cursorBlink = this.plugin.settings.cursorBlink;
  }

  applyTheme(): void {
    if (!this.term) return;
    this.term.options.theme = this.plugin.settings.autoThemeTerminal ? resolveXtermTheme() : undefined;
  }

  onResize(): void {
    this.fitAddon?.fit();
  }

  private async startPty(): Promise<void> {
    const pythonBin = await this.plugin.getPython3Bin();
    const shell = this.plugin.getUserShell();
    const resourcesDir = pathJoin(this.plugin.getPluginDir(), "resources");
    const helperPath = pathJoin(resourcesDir, "pty_helper.py");
    const port = this.plugin.reviewServer.getPort();

    // A restored cwd might no longer exist (deleted/moved directory since
    // the last session) -- fall back rather than handing PtyProcess a path
    // that would make the shell's own cwd-change (or the spawn itself) fail.
    // A terminal being opened right now gets its folder from the plugin:
    // its own state, which carries it too, only arrives after onOpen.
    if (!this.restoredCwd && this.plugin.openingTerminalCwd) {
      this.restoredCwd = this.plugin.openingTerminalCwd;
      this.plugin.openingTerminalCwd = null;
    }
    const restoredCwdStillExists = this.restoredCwd && fileExistsSync(this.restoredCwd);
    const cwd = restoredCwdStillExists ? this.restoredCwd! : this.plugin.getVaultBasePath();
    this.spawnCwd = cwd;
    this.pty = new PtyProcess({
      pythonBin,
      helperPath,
      shell,
      cwd,
      cols: this.term?.cols ?? 80,
      rows: this.term?.rows ?? 24,
      env: {
        ...withoutInheritedClaudeSession(getAllEnvVars()),
        TERM: "xterm-256color",
        TERMINUS_HOOK_PORT: String(port),
        TERMINUS_HOOK_TOKEN: this.token,
        // The agent API's command-line client and this terminal's public id
        // (see agentApi/). Always set; the API itself refuses while agent
        // control is off.
        TERMINUS_CLI: pathJoin(resourcesDir, "terminus"),
        TERMINUS_PYTHON: pythonBin,
        TERMINUS_TERMINAL_ID: this.publicId,
        // Our hooks as a settings file, which the shell integration's
        // `claude` wrapper passes with --settings, so a Claude started in a
        // folder outside the vault reports to this terminal too.
        TERMINUS_HOOK_SETTINGS: pathJoin(this.plugin.getPluginDir(), HOOK_SETTINGS_FILE),
        ...getShellIntegrationEnv(shell, resourcesDir),
      },
    });

    /** Hand xterm the raw bytes, NOT a per-chunk utf8 string. A PTY read
     *  boundary lands wherever the kernel filled the buffer, which is
     *  routinely mid-character -- decoding each chunk independently turns
     *  the split multi-byte sequence into two U+FFFD replacement chars.
     *  Claude Code's TUI draws its input box out of 3-byte box-drawing
     *  characters and fully redraws it on every keystroke, so a long input
     *  line reliably shredded the border into "?" glyphs. xterm's own
     *  decoder keeps state across write() calls and stitches the halves
     *  back together. bufferToBytes() rather than the Buffer itself: xterm
     *  takes a Uint8Array, and handing it a Buffer reads as an unsafe
     *  argument to the review bot's checker (see terminus-node-bridge). */
    this.pty.on("data", (chunk: Buffer) => this.writeToTerminal(bufferToBytes(chunk)));
    this.pty.on("stderr", (text: string) => new Notice(`Terminus: ${text.trim()}`));
    this.pty.on("error", (err) => new Notice(`Terminus: PTY error: ${errorMessage(err)}`));
    this.pty.on("exit", ({ code }: { code: number | null }) => {
      this.writeToTerminal(`\r\n[process exited${code !== null ? ` with code ${code}` : ""}]\r\n`);
      this.plugin.agentSessionStore.sessionEnded(this.token);
    });
    this.pty.on("ready", () => {
      if (this.startupDecided) return;
      this.startupDecided = true;
      if (this.startResume()) return;
      const command = this.launch?.command ?? this.plugin.settings.startupCommand.trim();
      this.pendingPrompt = this.launch?.prompt ?? null;
      this.submitPendingPrompt = this.launch?.submit === true;
      this.launch = null;
      if (command) this.pty?.write(`${command}\r`);
    });

    this.pty.start();
  }

  /** Resumes the saved Claude session in place of the startup command, in
   *  turn with other restored terminals (see ResumeQueue). A settled or
   *  snoozed group's terminal isn't resumed -- it was put away -- but says
   *  how to. Returns whether the startup command should be skipped. */
  private startResume(): boolean {
    if (!this.resumeOnStart || !this.claudeSession) return false;
    this.resumeOnStart = false;
    const resume = resumeCommand(this.claudeSession.id);
    // Claude looks a session up by the folder it ran in; without that
    // folder there's nothing to resume.
    const { cwd } = this.claudeSession;
    if (!resume || !fileExistsSync(cwd)) return false;
    const command = cwd === this.spawnCwd ? resume : `cd ${shellQuoteIfNeeded(cwd)} && ${resume}`;
    const group = this.groupIdValue ? this.plugin.groupStore.get(this.groupIdValue) : undefined;
    if (group && !isOpenGroup(group)) {
      this.writeToTerminal(`\x1b[90mClaude wasn't resumed while this group is put away. To pick it up: ${command}\x1b[0m\r\n`);
      return true;
    }
    this.plugin.resumeQueue.run(() => this.pty?.write(`${command}\r`));
    return true;
  }

  /** Claude's topic for its conversation names the terminal, and its group
   *  if nothing stronger has (see groupNaming.ts). A later topic renames the
   *  terminal again; the group keeps its first. */
  private onTitleChange(title: string): void {
    const topic = titleFromClaude(title);
    if (!topic) return;
    this.setAutoName(topic, "claude");
    if (this.groupIdValue) this.plugin.groupStore.autoName(this.groupIdValue, topic, "claude");
  }

  /** A command still running a few seconds in ("npm run dev") names a
   *  terminal that Claude hasn't. */
  private onCommandStarted(cmd: TrackedCommand): void {
    this.clearCommandNameTimer();
    const name = cmd.commandLine ? titleFromCommand(cmd.commandLine) : null;
    if (!name) return;
    this.commandNameTimer = window.setTimeout(() => {
      this.commandNameTimer = null;
      this.setAutoName(name, "command");
    }, COMMAND_NAME_DELAY_MS);
  }

  private clearCommandNameTimer(): void {
    if (this.commandNameTimer === null) return;
    window.clearTimeout(this.commandNameTimer);
    this.commandNameTimer = null;
  }

  /** A name the user typed always wins, and a command never replaces
   *  Claude's topic: when Claude exits, the terminal keeps that name. */
  private setAutoName(name: string, source: "claude" | "command"): void {
    if (this.customName) return;
    if (source === "command" && this.autoNameSource === "claude") return;
    if (name === this.autoName && source === this.autoNameSource) return;
    this.autoName = name;
    this.autoNameSource = source;
    this.app.workspace.requestSaveLayout();
    this.refreshIdentity();
  }

  /** Renders a small clickable badge next to a command that exited
   *  non-zero, anchored to a marker (so it stays correctly positioned as
   *  the buffer scrolls) at that command's own row -- see CommandTracker's
   *  MARKER_ROW_OFFSET for why that's the *start* marker, not a raw row
   *  number. exitCode === null means the shell-integration hook never fired
   *  a D for it (e.g. Ctrl-C'd) -- nothing to flag either way.
   *
   *  Positioned right after the row's actual visible text (not pinned to
   *  the terminal's right edge): xterm.js decorations overlay the cell
   *  grid rather than reserving space, so a fixed right-edge position
   *  would sit on top of the command text itself whenever the line runs
   *  long enough to reach it. Reading the row's real content length and
   *  placing the badge just past it keeps it in space that's guaranteed
   *  blank. */
  private handleCommandFinished(cmd: TrackedCommand): void {
    this.clearCommandNameTimer();
    if (!this.term || !cmd.exitCode) return;

    const line = this.term.buffer.active.getLine(cmd.startMarker.line);
    const contentLength = line ? line.translateToString(true).length : 0;
    const x = Math.min(contentLength + 1, Math.max(this.term.cols - 1, 0));

    const decoration = this.term.registerDecoration({
      marker: cmd.startMarker,
      anchor: "left",
      x,
      width: 1,
    });
    if (!decoration) return;

    this.failureBadges.set(cmd.id, decoration);
    decoration.onDispose(() => this.failureBadges.delete(cmd.id));

    // onRender is an event, not a one-time callback -- it fires again on
    // every scroll/resize/repaint of this decoration's row, reusing the
    // same underlying element each time. Without this guard, every firing
    // would attach another click listener on top of the previous ones, so
    // a single real click would fire the handler (and open the modal) once
    // per accumulated listener -- exactly the multiple-stacked-modal bug
    // this fixes.
    let listenerBound = false;
    decoration.onRender((el) => {
      el.addClass("terminus-failure-badge");
      el.setAttr("title", `Command exited with code ${cmd.exitCode} -- click for help`);
      el.textContent = "⚠";
      if (!listenerBound) {
        listenerBound = true;
        el.addEventListener("click", () => void this.onFailureBadgeClick(cmd));
      }
    });
  }

  private async onFailureBadgeClick(cmd: TrackedCommand): Promise<void> {
    // Includes a few preceding commands, not just this one -- e.g. a
    // failed `git push` at the end of `git init` / `git add` / `git
    // commit` / `git push` needs that earlier context to get a useful
    // suggestion, since the fix might be "you never committed" rather than
    // anything about push itself.
    const transcript = this.commandTracker?.getRecentContext(cmd) ?? "";
    const claudeBin = await this.plugin.getClaudeBin();
    new CommandHelpModal(this.app, claudeBin, cmd.exitCode ?? 0, transcript, this.plugin.settings.claudeAuthToken, (command) => {
      // Populates the terminal's input line without submitting it -- the
      // user reviews/edits and presses Enter themselves, same principle as
      // the rest of this plugin (Claude proposes, a human confirms before
      // anything actually happens).
      this.pty?.write(command);
      // The modal closing reveals the terminal again, but with multiple
      // terminals now supported it may not be obvious *which* one just got
      // the command -- name it explicitly rather than relying on the user
      // noticing.
      new Notice(`Terminus: suggested command added to ${this.getDisplayText()} — press Enter to run it`);
    }).open();
  }

  /**
   * Fires from the PreToolUse hook right before Claude's own Edit/Write
   * executes -- the write is NOT gated on this, it's allowed to proceed
   * immediately so a whole multi-edit turn completes uninterrupted. This
   * just records the pre-edit snapshot for later review/revert.
   */
  private async onChangeApplied(payload: FileToolHookPayload): Promise<void> {
    this.recordFileChange(await buildDiff(payload), payload);
  }

  /**
   * The Bash pair, which is how a shell write becomes reviewable. PreToolUse
   * snapshots the content of every file the command looks like it will write
   * (see server/shellWrites.ts); PostToolUse re-reads them and records the
   * ones that really changed, as a diff indistinguishable from a Write's --
   * same row, same Split Diff, same Keep/Reject.
   *
   * A path the parse guessed wrong costs nothing: its content still matches
   * the snapshot, so the comparison below drops it and no row appears. That
   * is what lets the parse be generous.
   */
  private async onShellCommand(payload: BashToolHookPayload): Promise<void> {
    if (payload.hook_event_name === "PreToolUse") {
      const targets = parseShellWriteTargets(payload.tool_input.command, payload.cwd, getEnvVar("HOME"));
      if (targets.length === 0) return;
      const snapshots = await Promise.all(
        targets.map(async (filePath) => ({ filePath, text: await readReviewableText(filePath) }))
      );
      const reviewable = snapshots.filter((s): s is { filePath: string; text: string | null } => s.text !== undefined);
      if (reviewable.length > 0) this.shellSnapshots.set(payload.tool_use_id, reviewable);
      return;
    }

    const snapshots = this.shellSnapshots.get(payload.tool_use_id);
    if (!snapshots) return;
    this.shellSnapshots.delete(payload.tool_use_id);

    for (const snapshot of snapshots) {
      const after = await readReviewableText(snapshot.filePath);
      // Unchanged, a file the command never touched at all, or one that
      // stopped being reviewable text (`cp` over it with an image, say).
      if (after === undefined || after === snapshot.text) continue;
      const before = snapshot.text ?? "";
      this.recordFileChange(
        {
          filePath: snapshot.filePath,
          oldText: before,
          newText: after ?? "",
          existedBefore: snapshot.text !== null,
          // Exact pre-command bytes, so Reject restores a modified file and
          // deletes one the command created (see PendingChangesStore).
          revertText: before,
        },
        payload
      );
    }
  }

  /**
   * Shared by the file tools, the Bash pair and the turn-end git pass:
   * everything that happens once a change has a diff.
   *
   * `live` says whether Claude is still mid-turn. It is false for the git
   * pass alone, which runs from finishTurn -- after the Stop hook has
   * already closed the turn and cleared the activity chip. Reporting those
   * changes as live work would put a finished session back into "working"
   * with an elapsed timer nothing will stop again, and raise the "Claude is
   * editing X" chip over a turn that is already over. The change itself is
   * still recorded in full; only the two signals that mean "work is
   * happening right now" are skipped.
   */
  private recordFileChange(diff: DiffResult, payload: PreToolUseHookPayload, live = true): void {
    if (live) {
      this.noteActivity(diff.filePath);
      this.plugin.agentSessionStore.fileEdited(this.token, diff.filePath, sessionIdentity(payload), payload.prompt_id);
      // A page in the Terminus browser built from this file shows the
      // session's companion at the part being changed.
      this.plugin.agentBrowser.agentEditing(this.token, diff);
      this.noteOpened(diff.filePath, "edited");
    }
    // Accounted for by a hook, so the shell-change check must not report it
    // (see checkShellChanges). Tracked even with that check off: the setting
    // can be turned on mid-session, and a Set of paths costs nothing.
    this.hookedFiles.add(diff.filePath);
    const editAgent = this.plugin.tracksSubagents && payload.agent_id ? { id: payload.agent_id, type: payload.agent_type ?? "" } : null;
    // Accumulated per turn and written out when the turn ends; a no-op
    // unless the user turned session logging on.
    this.plugin.sessionLog.noteEdit(this.token, diff, payload.prompt_id, editAgent);
    this.plugin.pendingChangesStore.recordChange({
      payload,
      diff,
      token: this.token,
      panelLabel: this.getDisplayText(),
      panelColor: this.effectiveColor,
      // Which user turn asked for this edit. The same id arrives on a
      // subagent's calls as on the lead's, so an edit lands under the
      // request the user actually made (see inboxModel's buildTurns).
      promptId: payload.prompt_id,
      // PreToolUse is a Classic hook, so agent_id arrives either way; it's
      // only kept while subagents are tracked.
      agent: editAgent,
    });
    // Doesn't reveal/focus the panel directly here -- Claude may make
    // several edits in one turn, and popping the sidebar open on each one
    // would be distracting mid-turn. Instead PendingChangesStore's
    // "recorded" event is debounced centrally in main.ts, so the panel
    // comes to front once, shortly after the last edit in a burst settles.

    void this.checkBacklinkBreakage(diff.filePath);
  }

  /** Runs after recordChange so a slow scan never delays the write itself
   *  (already happened by this point) -- uses the merged, coalesced diff
   *  (first oldText vs latest newText) so a multi-edit turn is checked as a
   *  whole, not edit-by-edit. */
  private async checkBacklinkBreakage(absoluteFilePath: string): Promise<void> {
    const relPath = pathRelative(this.plugin.getVaultBasePath(), absoluteFilePath);
    const file = this.app.vault.getAbstractFileByPath(relPath);
    if (!(file instanceof TFile)) return;

    const merged = this.plugin.pendingChangesStore.get(absoluteFilePath);
    if (!merged) return; // already resolved before this ran

    const broken = detectBacklinkBreakage(this.app, file, merged.diff.oldText, merged.diff.newText);
    this.plugin.pendingChangesStore.setBrokenBacklinks(absoluteFilePath, broken);
  }
}

/** Beyond this, a file is named but not diffed; see readReviewableText.
 *  Well under the review server's 5 MB body cap, and far past any note. */
const MAX_REVIEWABLE_CHARS = 2 * 1024 * 1024;

/**
 * A file's content for review: `null` when it isn't there, and `undefined`
 * when it can't be reviewed as text -- a directory (`rm -rf dist`), a
 * permission error, or binary content. Those are skipped rather than
 * guessed at, for two reasons: treating an unreadable file as absent would
 * make Reject delete something that is really there, and round-tripping
 * bytes that aren't text through a UTF-8 revert would corrupt them.
 */
async function readReviewableText(filePath: string): Promise<string | null | undefined> {
  let text: string | null;
  try {
    text = await readTextFileIfExists(filePath);
  } catch {
    return undefined;
  }
  if (text === null) return null;
  // A NUL byte is the cheap, reliable tell that this was never text.
  if (text.includes("\u0000")) return undefined;
  // Past this size a diff is unreadable anyway, and holding two copies of
  // it (the snapshot and the recorded change) is a real cost for a review
  // nobody can act on. Skipping sends it to the no-snapshot list instead,
  // which still names the file.
  if (text.length > MAX_REVIEWABLE_CHARS) return undefined;
  return text;
}

/** The session fields every hook payload carries, for AgentSessionStore.
 *  Empty for a bodyless call from an older bridge. */
function sessionIdentity(payload: { session_id?: string; transcript_path?: string; cwd?: string } | undefined): {
  sessionId?: string;
  transcriptPath?: string;
  cwd?: string;
} {
  if (!payload) return {};
  return { sessionId: payload.session_id, transcriptPath: payload.transcript_path, cwd: payload.cwd };
}

/** Two told lists, the same paths in the same order (null only equal to null). */
function sameList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((path, i) => path === b[i]);
}
