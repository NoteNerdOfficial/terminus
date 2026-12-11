import { pathJoin, pathRelative } from "terminus-node-bridge";

/**
 * Finding what in a line of terminal output is a link, kept apart from
 * xterm and Obsidian so it can be tested: everything it needs to know about
 * the filesystem and the vault comes in through `LinkResolverDeps`.
 */

export interface LinkResolverDeps {
  /** The shell's live cwd, or null before the first OSC 7. */
  cwd: string | null;
  vaultRoot: string;
  home: string | null;
  /** Whether anything exists at this absolute path. */
  exists(absolute: string): boolean;
  /** Whether a vault path (relative, forward slashes) is a file in the vault index. */
  isVaultFile(vaultPath: string): boolean;
  /** The vault path a wikilink's link text resolves to, or null. */
  resolveWikilink(linkpath: string): string | null;
}

export type LinkTarget =
  | { kind: "url"; index: number; text: string; href: string }
  | {
      kind: "file";
      index: number;
      text: string;
      absolute: string;
      /** 1-based, from a trailing ":42". */
      line?: number;
      /** "#Heading" or "#^block", from a wikilink or a markdown link. */
      subpath?: string;
    };

/**
 * Extensions a bare word must end in before it's treated as a file path.
 * Without a whitelist, a "word.word" matcher linkifies ordinary prose
 * ("e.g.", "1.0.24", "www.google.com"), and a terminal full of false
 * underlines is worse than no linkification at all.
 */
const FILE_EXTENSIONS = [
  "md", "markdown", "txt", "canvas", "base", "pdf",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "json", "jsonc",
  "css", "scss", "sass", "less", "html", "htm", "xml", "svg",
  "py", "rb", "php", "go", "rs", "java", "kt", "kts", "swift", "c", "h", "cpp", "hpp", "cc", "cs",
  "sh", "bash", "zsh", "fish", "ps1",
  "yml", "yaml", "toml", "ini", "conf", "cfg", "env", "lock",
  "sql", "csv", "tsv", "log",
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico",
  "mp3", "mp4", "mov", "wav", "m4a", "webm",
  "zip", "tar", "gz",
  "vue", "svelte", "astro",
];

/** One character of a path segment. Letters and digits in any script, so
 *  "Café.md" and "Notizen/Übersicht.md" match whole, plus emoji, which
 *  vault note names use often (the joiner and variation selector sit
 *  outside the class: they only ever combine with the emoji). `%` lets an encoded "Q3%20plan.md" through;
 *  it's decoded before resolving. */
const SEGMENT_CHAR = String.raw`(?:[\p{L}\p{M}\p{N}\p{Extended_Pictographic}_.@+\-%]|\u200d|\ufe0f)`;

/** No spaces: a path containing one is rare in plain terminal output, and
 *  allowing them makes the matcher swallow whole sentences. Spaced vault
 *  paths are found by growing a match leftwards instead (see below). */
const PATH_SEGMENT = `${SEGMENT_CHAR}+`;

/** Trailing `:12` / `:12:34` is the near-universal "file:line[:col]" form
 *  compilers, linters and Claude itself print -- captured so a click can
 *  land on the right line rather than just the top of the file.
 *  The lookahead stops an extension matching the front of a longer one
 *  ("x.js" out of "x.json") without refusing a sentence's closing period. */
const PATH_PATTERN = new RegExp(
  String.raw`(?:~\/|\.{1,2}\/|\/)?(?:${PATH_SEGMENT}\/)*${PATH_SEGMENT}\.(?:${FILE_EXTENSIONS.join("|")})(?::\d+){0,2}(?![\p{L}\p{N}_])`,
  "gu"
);

/** A word a spaced path may be grown over: a segment, or several with
 *  slashes between, as in "Acme Notes/Meeting notes.md". */
const WORD_CHAR = new RegExp(String.raw`(?:${SEGMENT_CHAR}|[\/~])`, "u");

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const FILE_URL_PATTERN = /file:\/\/[^\s<>"'`]+/gi;

/** `[[Note]]`, `[[Note#Heading]]`, `[[Note|alias]]`, `![[image.png]]`. */
const WIKILINK_PATTERN = /\[\[([^[\]|#\n]+)(#[^[\]|\n]*)?(?:\|[^[\]\n]*)?\]\]/g;

/** The target of a markdown link, `[text](Notes/Q3 plan.md)` or
 *  `[text](<Notes/Q3 plan.md>)`. Explicitly delimited, so spaces are fine. */
const MARKDOWN_TARGET_PATTERN = /\]\((<[^>\n]+>|[^()\s][^()\n]*?)\)/g;

/** How many words back a spaced path may reach. Note names run to a few
 *  words; a limit keeps a long line of prose from costing a lookup per word. */
const MAX_SPACED_WORDS = 8;

/** Prose routinely ends a sentence right after a URL or path, and the
 *  terminating punctuation is virtually never part of the target. Closing
 *  brackets are only trimmed when unbalanced, so a genuine `foo(1).md`
 *  survives. */
export function trimTrailingPunctuation(text: string): string {
  let result = text;
  for (;;) {
    // Indexed rather than String.at(): `at` is ES2022 and this project's
    // lib is ES2020, which leaves its result untyped.
    const last = result[result.length - 1];
    if (!last) break;
    if (".,;:!?'\"".includes(last)) {
      result = result.slice(0, -1);
      continue;
    }
    const opener = last === ")" ? "(" : last === "]" ? "[" : last === "}" ? "{" : null;
    if (opener) {
      const opens = result.split(opener).length - 1;
      const closes = result.split(last).length - 1;
      if (closes > opens) {
        result = result.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return result;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

/** "notes.md:12:4" → path and 1-based line. */
export function splitLineSuffix(raw: string): { path: string; line?: number } {
  const match = /^(.*?):(\d+)(?::\d+)?$/.exec(raw);
  if (!match?.[1]) return { path: raw };
  return { path: match[1], line: Number(match[2]) };
}

function decodePercent(path: string): string {
  if (!/%[0-9A-Fa-f]{2}/.test(path)) return path;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The absolute paths a printed path could mean, most likely first. A
 *  relative one is relative to wherever the shell is -- but Claude also
 *  names vault files from the vault root when the shell is in a subfolder,
 *  so the vault root comes second. */
function absoluteCandidates(path: string, deps: LinkResolverDeps): string[] {
  if (path.startsWith("~/")) return deps.home ? [pathJoin(deps.home, path.slice(2))] : [];
  if (isAbsolutePath(path)) return [path];
  const roots = deps.cwd && deps.cwd !== deps.vaultRoot ? [deps.cwd, deps.vaultRoot] : [deps.vaultRoot];
  return roots.map((root) => pathJoin(root, path));
}

function vaultPathOf(absolute: string, deps: LinkResolverDeps): string | null {
  const relative = pathRelative(deps.vaultRoot, absolute).replace(/\\/g, "/");
  if (!relative || relative.startsWith("../") || relative === ".." || isAbsolutePath(relative)) return null;
  return relative;
}

/**
 * The absolute path of the file `printed` names, or null when it names
 * none. `vaultOnly` asks the vault index rather than the disk: used for
 * guesses (a path grown over spaces), where only a vault file counts and
 * the in-memory lookup keeps the guessing cheap.
 */
export function resolvePrintedPath(printed: string, deps: LinkResolverDeps, vaultOnly = false): string | null {
  const bare = printed.startsWith("@") ? printed.slice(1) : printed;
  const forms = [bare];
  const decoded = decodePercent(bare);
  if (decoded !== bare) forms.push(decoded);
  for (const form of forms) {
    for (const absolute of absoluteCandidates(form, deps)) {
      if (vaultOnly) {
        const vaultPath = vaultPathOf(absolute, deps);
        if (vaultPath && deps.isVaultFile(vaultPath)) return absolute;
      } else if (deps.exists(absolute)) {
        return absolute;
      }
    }
  }
  return null;
}

/** A `file://` URL as a local path, or null when it isn't one. */
export function fileUrlToPath(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "file:" || (url.host && url.host !== "localhost")) return null;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  // file:///C:/x on Windows.
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

/** The character ending just before `index`, whole: an emoji is two
 *  UTF-16 units, and half of one matches no character class. */
function codePointBefore(text: string, index: number): string {
  if (index <= 0) return "";
  const low = text.charCodeAt(index - 1);
  if (index >= 2 && low >= 0xdc00 && low <= 0xdfff) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text.slice(index - 1, index);
}

/**
 * Grows a path match leftwards over single spaces, for vault paths like
 * "Acme Notes/Meeting notes.md" that the space-free matcher only sees the
 * tail of ("notes.md"). Returns the longest stretch that names a vault
 * file, or null.
 */
function growOverSpaces(
  text: string,
  start: number,
  end: number,
  deps: LinkResolverDeps
): { start: number; absolute: string } | null {
  let best: { start: number; absolute: string } | null = null;
  let pos = start;
  for (let words = 0; words < MAX_SPACED_WORDS; words++) {
    if (text[pos - 1] !== " ") break;
    let wordStart = pos - 1;
    for (;;) {
      const back = codePointBefore(text, wordStart);
      if (!back || !WORD_CHAR.test(back)) break;
      wordStart -= back.length;
    }
    if (wordStart === pos - 1) break;
    pos = wordStart;
    const { path } = splitLineSuffix(text.slice(pos, end));
    const absolute = resolvePrintedPath(path, deps, true);
    if (absolute) best = { start: pos, absolute };
  }
  return best;
}

function overlaps(claimed: Array<[number, number]>, start: number, end: number): boolean {
  return claimed.some(([from, to]) => start < to && end > from);
}

/**
 * Every link in one logical line of output: URLs, and file references that
 * resolve to a real file. Earlier kinds win where matches overlap -- a
 * wikilink over the path inside it, a URL over the "example.com/foo.md"
 * a path matcher would happily claim out of its middle.
 */
export function findLinkTargets(text: string, deps: LinkResolverDeps): LinkTarget[] {
  const targets: LinkTarget[] = [];
  const claimed: Array<[number, number]> = [];
  const claim = (target: LinkTarget) => {
    claimed.push([target.index, target.index + target.text.length]);
    targets.push(target);
  };

  WIKILINK_PATTERN.lastIndex = 0;
  for (let match = WIKILINK_PATTERN.exec(text); match; match = WIKILINK_PATTERN.exec(text)) {
    const linkpath = match[1]?.trim();
    if (!linkpath) continue;
    const vaultPath = deps.resolveWikilink(linkpath);
    if (!vaultPath) continue;
    const subpath = match[2] && match[2].length > 1 ? match[2] : undefined;
    claim({ kind: "file", index: match.index, text: match[0], absolute: pathJoin(deps.vaultRoot, vaultPath), subpath });
  }

  URL_PATTERN.lastIndex = 0;
  for (let match = URL_PATTERN.exec(text); match; match = URL_PATTERN.exec(text)) {
    const matched = trimTrailingPunctuation(match[0]);
    if (!matched || overlaps(claimed, match.index, match.index + matched.length)) continue;
    const href = matched.startsWith("www.") ? `https://${matched}` : matched;
    claim({ kind: "url", index: match.index, text: matched, href });
  }

  FILE_URL_PATTERN.lastIndex = 0;
  for (let match = FILE_URL_PATTERN.exec(text); match; match = FILE_URL_PATTERN.exec(text)) {
    const matched = trimTrailingPunctuation(match[0]);
    if (!matched || overlaps(claimed, match.index, match.index + matched.length)) continue;
    const path = fileUrlToPath(matched);
    if (path && deps.exists(path)) claim({ kind: "file", index: match.index, text: matched, absolute: path });
  }

  MARKDOWN_TARGET_PATTERN.lastIndex = 0;
  for (let match = MARKDOWN_TARGET_PATTERN.exec(text); match; match = MARKDOWN_TARGET_PATTERN.exec(text)) {
    const raw = match[1] ?? "";
    const index = match.index + 2;
    if (overlaps(claimed, index, index + raw.length)) continue;
    const inner = raw.startsWith("<") ? raw.slice(1, -1) : raw;
    // A scheme: http(s) was taken above, and nothing else is ours to open.
    if (/^[a-z][a-z0-9+.-]*:/i.test(inner)) continue;
    const hash = inner.indexOf("#");
    const target = hash === -1 ? inner : inner.slice(0, hash);
    const subpath = hash === -1 || hash === inner.length - 1 ? undefined : inner.slice(hash);
    const { path, line } = splitLineSuffix(target.trim());
    const absolute = path ? resolvePrintedPath(path, deps) : null;
    if (absolute) claim({ kind: "file", index, text: raw, absolute, line, subpath: subpath && decodePercent(subpath) });
  }

  PATH_PATTERN.lastIndex = 0;
  for (let match = PATH_PATTERN.exec(text); match; match = PATH_PATTERN.exec(text)) {
    const matched = trimTrailingPunctuation(match[0]);
    if (!matched) continue;
    const end = match.index + matched.length;
    // Claude Code's file mentions: "@Notes/plan.md". The @ isn't part of the path.
    const start = matched.startsWith("@") ? match.index + 1 : match.index;
    if (overlaps(claimed, start, end)) continue;
    const { path, line } = splitLineSuffix(text.slice(start, end));

    const grown = growOverSpaces(text, start, end, deps);
    if (grown && !overlaps(claimed, grown.start, end)) {
      const from = text[grown.start] === "@" ? grown.start + 1 : grown.start;
      claim({ kind: "file", index: from, text: text.slice(from, end), absolute: grown.absolute, line });
      continue;
    }

    // Only link a path that actually resolves. This is what keeps
    // fragments of hard-wrapped paths out: a TUI that wraps its own output
    // (Claude Code draws inside a bordered box and emits real newlines,
    // so there is no isWrapped flag to rejoin on) leaves the tail of a long
    // path sitting at the start of the next line, where it matches this
    // pattern perfectly well on its own. No amount of pattern tightening
    // distinguishes that from a genuine relative path; asking the
    // filesystem does. It also disposes of prose false positives for free.
    const absolute = resolvePrintedPath(path, deps);
    if (absolute) claim({ kind: "file", index: start, text: text.slice(start, end), absolute, line });
  }

  return targets.sort((a, b) => a.index - b.index);
}
