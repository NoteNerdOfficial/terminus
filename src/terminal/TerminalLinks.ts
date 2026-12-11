import { App, Notice, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { IBufferCell, IBufferRange, IDisposable, ILink, ILinkHandler, Terminal } from "@xterm/xterm";
import { fileExistsSync, getEnvVar, pathRelative } from "terminus-node-bridge";
import { openWithSystemDefaultApp } from "../util/systemOpen";
import { isAllowedBrowserUrl, isHtmlPath, isServableRelativePath } from "../browser/policy";
import { fileUrlToPath, findLinkTargets, LinkResolverDeps, LinkTarget } from "./linkTargets";

/** Opens links in the Terminus browser rather than the system's. */
export interface TerminusBrowserLinks {
  /** A page on this computer (localhost, 127.0.0.1, [::1]). */
  openUrl(url: string): Promise<WorkspaceLeaf>;
  /** An HTML file. Null when it isn't in `roots` or is a dotfile, so the
   *  link opens the way it would have otherwise. */
  openFile(absolutePath: string, roots: string[]): Promise<WorkspaceLeaf | null>;
}

export interface TerminalLinkContext {
  app: App;
  /** The shell's live cwd (CwdTracker), or null before the first OSC 7
   *  arrives -- relative paths fall back to the vault root in that case. */
  getCwd(): string | null;
  getVaultBasePath(): string;
  /** A note tab this terminal just opened, so it can join the terminal's
   *  group (Multi-agent). */
  onTabOpened?: (leaf: WorkspaceLeaf) => void;
  /** The Terminus browser, or null when local links open in the system's
   *  browser (the setting is off, or this Obsidian can't host it). */
  terminusBrowser?: () => TerminusBrowserLinks | null;
}

/** Guards against a pathological wrapped "line" (a minified blob, a base64
 *  payload) turning one hover into a multi-megabyte string scan. Claude's
 *  own wrapped output is a handful of rows. */
const MAX_WRAPPED_ROWS = 20;

interface LogicalLine {
  text: string;
  /** 0-based buffer row the joined text starts at. */
  startRow: number;
  /** For each UTF-16 unit of `text`, the first and last cell it occupies,
   *  counted from column 0 of `startRow`. A wide glyph (CJK, most emoji)
   *  takes two cells and a non-BMP one two code units, so string offsets
   *  and cells only line up on plain ASCII -- and vault note names are
   *  exactly where emoji and accented names turn up. */
  firstCell: number[];
  lastCell: number[];
}

/**
 * xterm hands provideLinks a single buffer row, but a long path or URL is
 * routinely split across several rows by wrapping -- matching row-by-row
 * would find only the fragments. Walks back to the start of the wrapped
 * run and forward to its end, joining them into the logical line the user
 * actually sees.
 *
 * Built cell by cell rather than with translateToString so each character
 * keeps the cells it came from: an empty cell reads as a space, and the
 * placeholder cell after a wide glyph is skipped.
 */
function readLogicalLine(term: Terminal, bufferLineNumber: number): LogicalLine | null {
  const buffer = term.buffer.active;
  const hovered = bufferLineNumber - 1;

  let startRow = hovered;
  while (startRow > 0 && hovered - startRow < MAX_WRAPPED_ROWS && buffer.getLine(startRow)?.isWrapped) {
    startRow--;
  }
  let endRow = hovered;
  while (
    endRow + 1 < buffer.length &&
    endRow - startRow < MAX_WRAPPED_ROWS &&
    buffer.getLine(endRow + 1)?.isWrapped
  ) {
    endRow++;
  }

  const cols = term.cols;
  let text = "";
  const firstCell: number[] = [];
  const lastCell: number[] = [];
  let cell: IBufferCell | undefined;
  for (let row = startRow; row <= endRow; row++) {
    const line = buffer.getLine(row);
    if (!line) return null;
    const rowOffset = (row - startRow) * cols;
    for (let x = 0; x < line.length; x++) {
      cell = line.getCell(x, cell);
      if (!cell) break;
      const width = cell.getWidth();
      if (width === 0) continue;
      const chars = cell.getChars() || " ";
      for (let i = 0; i < chars.length; i++) {
        firstCell.push(rowOffset + x);
        lastCell.push(rowOffset + x + width - 1);
      }
      text += chars;
    }
  }
  return { text, startRow, firstCell, lastCell };
}

/** A match in the logical line back into 1-based buffer coordinates. */
function toBufferRange(logical: LogicalLine, cols: number, index: number, length: number): IBufferRange | null {
  const first = logical.firstCell[index];
  const last = logical.lastCell[index + length - 1];
  if (first === undefined || last === undefined) return null;
  return {
    start: { x: (first % cols) + 1, y: logical.startRow + Math.floor(first / cols) + 1 },
    end: { x: (last % cols) + 1, y: logical.startRow + Math.floor(last / cols) + 1 },
  };
}

/** The folders an HTML file a terminal prints may be opened from in the
 *  Terminus browser: the vault and the shell's folder, as for an agent. */
function browserRoots(ctx: TerminalLinkContext): string[] {
  const cwd = ctx.getCwd();
  return cwd ? [ctx.getVaultBasePath(), cwd] : [ctx.getVaultBasePath()];
}

/** Whether a path link opens in the Terminus browser on Cmd/Ctrl+click:
 *  an HTML file in the vault or the shell's folder. Symlinks are checked
 *  again when it opens. */
function pathOpensInTerminusBrowser(ctx: TerminalLinkContext, absolute: string): boolean {
  if (!isHtmlPath(absolute) || !ctx.terminusBrowser?.()) return false;
  return browserRoots(ctx).some((root) => isServableRelativePath(pathRelative(root, absolute)));
}

interface FileTarget {
  absolute: string;
  /** What was printed, for a "couldn't find" notice. */
  label: string;
  line?: number;
  subpath?: string;
}

async function openPathTarget(ctx: TerminalLinkContext, target: FileTarget, systemBrowser: boolean): Promise<void> {
  const { absolute, label: path, line, subpath } = target;

  // Only while the setting is on: off, an HTML file opens as it always did,
  // Shift or not.
  const browser = isHtmlPath(absolute) ? ctx.terminusBrowser?.() : null;
  if (browser) {
    // Cmd/Ctrl+Shift: the system's browser.
    if (systemBrowser) {
      if (fileExistsSync(absolute)) openWithSystemDefaultApp(absolute);
      else new Notice(`Terminus: couldn't find ${path}`);
      return;
    }
    try {
      const leaf = await browser.openFile(absolute, browserRoots(ctx));
      if (leaf) {
        ctx.onTabOpened?.(leaf);
        return;
      }
    } catch (err) {
      new Notice(`Terminus: ${err instanceof Error ? err.message : String(err)}`, 8000);
      return;
    }
  }

  const relative = pathRelative(ctx.getVaultBasePath(), absolute).replace(/\\/g, "/");

  if (!relative.startsWith("..")) {
    const file = ctx.app.vault.getAbstractFileByPath(relative);
    if (file instanceof TFile) {
      const leaf = ctx.app.workspace.getLeaf("tab");
      // Handed to openFile() as ephemeral state rather than applied
      // afterwards: the view finishes applying its own state, scroll
      // position included, after this promise settles, so a scroll issued
      // once it resolves gets overwritten and the file sits at the top.
      // The `:42` suffix is 1-based (compilers, linters and Claude all
      // count from one); eState.line is 0-based.
      // A wikilink's "#Heading" goes the same way, as the subpath
      // Obsidian's own link navigation hands the view.
      const eState =
        line !== undefined ? { line: Math.max(0, line - 1) } : subpath !== undefined ? { subpath } : undefined;
      await leaf.openFile(file, eState ? { eState } : undefined);
      ctx.onTabOpened?.(leaf);
      return;
    }
  }

  // Everything that lands here is a real file Obsidian simply can't show
  // as a note: a dot-file or anything under a dot-folder (the vault index
  // structurally excludes dot-prefixed paths, so getAbstractFileByPath
  // never returns one), a path outside the vault, or an extension no
  // editor view is registered for. Handing it to the OS is what a click on
  // a path in a terminal is asking for -- the alternative was a notice
  // explaining that nothing would happen.
  if (fileExistsSync(absolute)) {
    openWithSystemDefaultApp(absolute);
    return;
  }
  new Notice(`Terminus: couldn't find ${path}`);
}

function openUrlTarget(ctx: TerminalLinkContext, raw: string, systemBrowser: boolean): void {
  const normalized = raw.startsWith("www.") ? `https://${raw}` : raw;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    new Notice(`Terminus: not a valid URL: ${raw}`);
    return;
  }
  // The matcher only ever produces http/https, but re-checking after
  // parsing keeps that guarantee local to the thing that acts on it.
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  // A page on this computer, such as a dev server's: the Terminus browser,
  // unless Shift asks for the system's. Anything else always goes there.
  const browser = systemBrowser || !isAllowedBrowserUrl(parsed.href) ? null : ctx.terminusBrowser?.();
  if (browser) {
    browser.openUrl(parsed.href).then(
      (leaf) => ctx.onTabOpened?.(leaf),
      (err: unknown) => new Notice(`Terminus: ${err instanceof Error ? err.message : String(err)}`, 8000)
    );
    return;
  }
  window.open(parsed.href, "_blank");
}

interface Candidate {
  index: number;
  text: string;
  /** Cmd/Ctrl+click opens it in the Terminus browser. */
  inTerminusBrowser: boolean;
  /** `systemBrowser`: Shift was held too. */
  open(systemBrowser: boolean): void;
}

function resolverDeps(ctx: TerminalLinkContext): LinkResolverDeps {
  const { vault, metadataCache } = ctx.app;
  return {
    cwd: ctx.getCwd(),
    vaultRoot: ctx.getVaultBasePath(),
    home: getEnvVar("HOME") ?? getEnvVar("USERPROFILE") ?? null,
    exists: fileExistsSync,
    isVaultFile: (vaultPath) => vault.getAbstractFileByPath(vaultPath) instanceof TFile,
    // As if written in a note at the vault root: the terminal has no note
    // of its own to resolve relative to.
    resolveWikilink: (linkpath) => metadataCache.getFirstLinkpathDest(linkpath, "")?.path ?? null,
  };
}

function toCandidate(ctx: TerminalLinkContext, target: LinkTarget): Candidate {
  if (target.kind === "url") {
    return {
      index: target.index,
      text: target.text,
      inTerminusBrowser: isAllowedBrowserUrl(target.href) && !!ctx.terminusBrowser?.(),
      open: (systemBrowser) => openUrlTarget(ctx, target.href, systemBrowser),
    };
  }
  const file: FileTarget = { absolute: target.absolute, label: target.text, line: target.line, subpath: target.subpath };
  return {
    index: target.index,
    text: target.text,
    inTerminusBrowser: pathOpensInTerminusBrowser(ctx, target.absolute),
    open: (systemBrowser) => void openPathTarget(ctx, file, systemBrowser),
  };
}

function findCandidates(ctx: TerminalLinkContext, text: string): Candidate[] {
  const deps = resolverDeps(ctx);
  return findLinkTargets(text, deps).map((target) => toCandidate(ctx, target));
}

/**
 * A small tooltip anchored inside the terminal, matching what VS Code shows
 * on a terminal link. It's what makes the modifier requirement
 * discoverable -- without it, an underlined path that ignores a plain click
 * reads as broken.
 *
 * The "xterm-hover" class is load-bearing, not decoration: xterm checks for
 * it in Linkifier's mousemove handler and stops treating the pointer as
 * having left the link, so the tooltip doesn't flicker itself out of
 * existence when the mouse crosses onto it.
 */
class LinkTooltip {
  private el: HTMLElement | null = null;

  constructor(private readonly term: Terminal) {}

  show(event: MouseEvent, label: string): void {
    const parent = this.term.element;
    if (!parent) return;
    this.hide();
    const el = parent.createDiv({ cls: "xterm-hover terminus-link-hover", text: label });
    const bounds = parent.getBoundingClientRect();
    // Centred on the pointer, but kept inside the terminal: near its edge
    // a centred tooltip would be cut off.
    const half = el.offsetWidth / 2;
    const left = Math.min(Math.max(event.clientX - bounds.left, half), Math.max(half, bounds.width - half));
    el.setCssProps({
      "--terminus-link-hover-left": `${left}px`,
      "--terminus-link-hover-top": `${event.clientY - bounds.top}px`,
    });
    this.el = el;
  }

  hide(): void {
    this.el?.remove();
    this.el = null;
  }
}

const MODIFIER_LABEL = Platform.isMacOS ? "Cmd" : "Ctrl";

interface PlacedCandidate {
  candidate: Candidate;
  range: IBufferRange;
}

/** The links our own matcher finds that touch one buffer row (1-based). */
function candidatesOnRow(term: Terminal, ctx: TerminalLinkContext, bufferLineNumber: number): PlacedCandidate[] {
  const logical = readLogicalLine(term, bufferLineNumber);
  if (!logical) return [];
  const placed: PlacedCandidate[] = [];
  for (const candidate of findCandidates(ctx, logical.text)) {
    const range = toBufferRange(logical, term.cols, candidate.index, candidate.text.length);
    if (!range) continue;
    // provideLinks is called per row, but the joined logical line spans
    // several -- drop matches that don't touch the row actually asked
    // about, or every row of a wrapped run reports the same link.
    if (bufferLineNumber < range.start.y || bufferLineNumber > range.end.y) continue;
    placed.push({ candidate, range });
  }
  return placed;
}

function rangeContains(range: IBufferRange, x: number, y: number): boolean {
  if (y < range.start.y || y > range.end.y) return false;
  if (y === range.start.y && x < range.start.x) return false;
  if (y === range.end.y && x > range.end.x) return false;
  return true;
}

function tooltipLabel(candidate: Candidate): string {
  return candidate.inTerminusBrowser
    ? `${MODIFIER_LABEL} + click: Terminus browser · add Shift for your browser`
    : `${MODIFIER_LABEL} + click to open`;
}

/**
 * Makes file paths and URLs in terminal output clickable.
 *
 * Activation deliberately requires Cmd/Ctrl rather than a plain click, the
 * same as VS Code's terminal (xterm's own default is a plain click). A
 * terminal is a surface people click constantly just to focus it or move
 * the cursor, and Claude's output is dense with paths -- on a plain click
 * every one of those becomes an accidental tab.
 */
export function registerTerminalLinks(term: Terminal, ctx: TerminalLinkContext): IDisposable {
  const tooltip = new LinkTooltip(term);

  const provider = term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const links: ILink[] = [];
      for (const { candidate, range } of candidatesOnRow(term, ctx, bufferLineNumber)) {
        links.push({
          range,
          text: candidate.text,
          activate(event) {
            // Plain clicks fall through to xterm's normal focus/selection
            // handling, which is what makes the terminal still feel like a
            // terminal.
            if (!event.metaKey && !event.ctrlKey) return;
            tooltip.hide();
            candidate.open(event.shiftKey);
          },
          hover(event) {
            tooltip.show(event, tooltipLabel(candidate));
          },
          leave() {
            tooltip.hide();
          },
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  });

  term.options.linkHandler = osc8LinkHandler(term, ctx, tooltip);

  return {
    dispose() {
      tooltip.hide();
      provider.dispose();
      term.options.linkHandler = null;
    },
  };
}

/**
 * OSC 8 hyperlinks: the escape sequence a program uses to make text a link
 * whose target isn't printed. Claude Code emits them when it believes the
 * terminal supports them -- inherited from the environment Obsidian was
 * launched from -- for URLs and for the file paths it names.
 *
 * Without a handler of its own, xterm opens one on a plain click behind a
 * confirm() dialog, and drops `file://` targets entirely. This routes both
 * through the same openers, and the same Cmd/Ctrl rule, as everything else.
 * Only http(s) and file targets are acted on: the target is whatever the
 * program wrote, and no other scheme is ours to hand to the OS.
 */
function osc8LinkHandler(term: Terminal, ctx: TerminalLinkContext, tooltip: LinkTooltip): ILinkHandler {
  // xterm asks its own OSC 8 provider before ours and lets it win where
  // the two overlap. When the hyperlink's visible text is itself a link we
  // recognise -- a printed "notes.md:42", say -- that one is used: it
  // carries the line, and the Terminus-browser routing, a bare file:// URL
  // has lost.
  const ownAt = (range: IBufferRange): Candidate | null =>
    candidatesOnRow(term, ctx, range.start.y).find((placed) =>
      rangeContains(placed.range, range.start.x, range.start.y)
    )?.candidate ?? null;

  const open = (uri: string, systemBrowser: boolean): void => {
    if (/^https?:\/\//i.test(uri)) {
      openUrlTarget(ctx, uri, systemBrowser);
      return;
    }
    const path = fileUrlToPath(uri);
    if (path === null) return;
    if (!fileExistsSync(path)) {
      new Notice(`Terminus: couldn't find ${path}`);
      return;
    }
    void openPathTarget(ctx, { absolute: path, label: path }, systemBrowser);
  };
  return {
    allowNonHttpProtocols: true,
    activate(event, uri, range) {
      if (!event.metaKey && !event.ctrlKey) return;
      tooltip.hide();
      const own = ownAt(range);
      if (own) own.open(event.shiftKey);
      else open(uri, event.shiftKey);
    },
    hover(event, uri, range) {
      const own = ownAt(range);
      if (own) {
        tooltip.show(event, tooltipLabel(own));
        return;
      }
      if (!/^https?:\/\//i.test(uri) && fileUrlToPath(uri) === null) return;
      tooltip.show(event, `${MODIFIER_LABEL} + click to open`);
    },
    leave() {
      tooltip.hide();
    },
  };
}
