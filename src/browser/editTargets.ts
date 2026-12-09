/**
 * Where on a page an agent's edit lands, worked out from the edit itself:
 * the PreToolUse hook says which file is about to change and how, before
 * it's written, and the page is still showing the old version. So each
 * changed stretch of the old file is turned into things the page can be
 * searched for (see FIND_EDIT_TARGET in pinPlace.ts):
 *
 *   - **Text** a person would see: an HTML element's words, a note's line,
 *     a string in a script.
 *   - **Selectors**: a CSS rule's, the id and classes on a changed tag, a
 *     script's querySelector.
 *
 * A pure insertion has nothing old to point at, so the lines either side of
 * it stand in: new content goes next to them. Nothing here needs Obsidian
 * or a page, so it can be tested on its own.
 */

import { diffLines } from "diff";

/** What to look for on the page for one changed stretch of a file. */
export interface EditHints {
  /** Visible text near the change, lowercased, whitespace collapsed. */
  texts: string[];
  /** CSS selectors the change names. */
  selectors: string[];
}

export type SourceKind = "markup" | "component" | "css" | "script" | "markdown" | "other";

/** How many changed stretches of one write are shown, in file order. */
export const MAX_EDIT_STOPS = 4;
const MAX_TEXTS = 6;
const MAX_SELECTORS = 6;
/** Past this a file is too big to diff on the spot, the hook's thread. */
const MAX_DIFF_CHARS = 400_000;
/** The most a diff may take there before the cheap answer is used. */
const DIFF_BUDGET_MS = 40;
/** How far either side of a change to look for something to point at. */
const MAX_WIDEN = 3;

export function sourceKindOf(path: string): SourceKind {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  if (["html", "htm", "svg", "xhtml"].includes(ext)) return "markup";
  if (["jsx", "tsx", "vue", "svelte", "astro"].includes(ext)) return "component";
  if (["css", "scss", "sass", "less"].includes(ext)) return "css";
  if (["js", "mjs", "cjs", "ts", "mts"].includes(ext)) return "script";
  if (["md", "markdown"].includes(ext)) return "markdown";
  return "other";
}

/** Whether an edit to this file can change what a page shows, when
 *  Terminus doesn't know which file the page is built from. */
export function isWebSource(path: string): boolean {
  return sourceKindOf(path) !== "other";
}

/**
 * The changed stretches of a file, as [start, end) line ranges in the old
 * text (end === start for a pure insertion), first MAX_EDIT_STOPS of them.
 * This runs inside the edit hook, on Obsidian's thread, so the diff gets
 * DIFF_BUDGET_MS: a big file rewritten end to end can take seconds, and
 * then the one stretch from the first changed line to the last stands in.
 */
export function changedRanges(oldText: string, newText: string): { start: number; end: number }[] {
  if (oldText === newText || oldText.length > MAX_DIFF_CHARS || newText.length > MAX_DIFF_CHARS) return [];
  const parts = diffLines(oldText, newText, { timeout: DIFF_BUDGET_MS });
  if (!parts) return [outerRange(oldText, newText)];
  const ranges: { start: number; end: number }[] = [];
  let line = 0;
  let open: { start: number; end: number } | null = null;
  for (const part of parts) {
    const count = part.count ?? part.value.split("\n").length - (part.value.endsWith("\n") ? 1 : 0);
    if (part.added || part.removed) {
      open ??= { start: line, end: line };
      if (part.removed) {
        line += count;
        open.end = line;
      }
      continue;
    }
    if (open) ranges.push(open);
    open = null;
    if (ranges.length >= MAX_EDIT_STOPS) return ranges;
    line += count;
  }
  if (open && ranges.length < MAX_EDIT_STOPS) ranges.push(open);
  return ranges;
}

/** The old lines between the first and the last that differ. */
function outerRange(oldText: string, newText: string): { start: number; end: number } {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { start, end: a.length - tail };
}

/**
 * What to look for on the page for each changed stretch of a file about to
 * be written: one entry per stretch that names anything, in file order.
 */
export function editHints(path: string, oldText: string, newText: string): EditHints[] {
  const kind = sourceKindOf(path);
  if (kind === "other") return [];
  const lines = oldText.split("\n");
  const out: EditHints[] = [];
  for (const range of changedRanges(oldText, newText)) {
    // Widen until something on the page can be named: an edit to a closing
    // tag or a blank line still belongs to what's around it.
    for (let widen = range.end > range.start ? 0 : 1; widen <= MAX_WIDEN; widen++) {
      const start = Math.max(0, range.start - widen);
      const end = Math.min(lines.length, range.end + widen);
      const hints = hintsFor(kind, lines, start, end);
      if (hints.texts.length || hints.selectors.length) {
        out.push(hints);
        break;
      }
    }
  }
  return out;
}

/** The hints in lines [start, end) of a file of this kind. */
export function hintsFor(kind: SourceKind, lines: string[], start: number, end: number): EditHints {
  const window = lines.slice(start, end).join("\n");
  const before = lines.slice(0, start).join("\n");
  const texts: string[] = [];
  const selectors: string[] = [];
  switch (kind) {
    case "css":
      selectors.push(...cssSelectors(before, window));
      break;
    case "script":
      scriptHints(window, texts, selectors);
      break;
    case "markdown":
      if (!inFrontmatter(lines, start)) texts.push(...markdownTexts(window));
      break;
    case "markup":
    case "component": {
      const inside = embeddedIn(before);
      if (inside === "style") {
        selectors.push(...cssSelectors(before.slice(before.toLowerCase().lastIndexOf("<style")), window));
      } else if (inside === "script" || (kind === "component" && looksLikeCode(window))) {
        scriptHints(window, texts, selectors);
        if (kind === "component") markupHints(window, texts, selectors);
      } else {
        markupHints(window, texts, selectors);
      }
      break;
    }
  }
  return { texts: unique(texts).slice(0, MAX_TEXTS), selectors: unique(selectors).slice(0, MAX_SELECTORS) };
}

// ---- CSS ----

/** The selectors of the rules a stretch of CSS is in or touches. */
function cssSelectors(before: string, window: string): string[] {
  const out: string[] = [];
  const enclosing = enclosingRule(stripCssComments(before));
  if (enclosing) out.push(...cleanSelectors(enclosing));
  for (const match of stripCssComments(window).matchAll(/([^{};]+)\{/g)) out.push(...cleanSelectors(match[1]!));
  return out;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?(\*\/|$)/g, "");
}

/** The selector of the rule still open at the end of `css`, or null. */
function enclosingRule(css: string): string | null {
  let depth = 0;
  for (let i = css.length - 1; i >= 0; i--) {
    const c = css[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth > 0) {
        depth--;
        continue;
      }
      const head = css.slice(0, i);
      const from = Math.max(head.lastIndexOf("{"), head.lastIndexOf("}"), head.lastIndexOf(";"));
      // The first rule in a <style> element starts after its tag.
      return head.slice(from + 1).replace(/^[\s\S]*<style[^>]*>/i, "");
    }
  }
  return null;
}

/** States and pseudo-elements a page isn't in when it's searched. */
const PSEUDO = /::?(hover|focus|focus-visible|focus-within|active|visited|link|target|checked|disabled|enabled|placeholder-shown|invalid|valid|before|after|first-letter|first-line|selection|placeholder|marker|backdrop|-webkit-[\w-]+|-moz-[\w-]+)(?![\w-])(\([^)]*\))?/g;

/** A rule's selector list as selectors the page can be searched with. */
function cleanSelectors(list: string): string[] {
  const out: string[] = [];
  const trimmed = list.trim();
  if (!trimmed || trimmed.startsWith("@")) return out;
  for (const raw of trimmed.split(",")) {
    const selector = raw.replace(PSEUDO, "").replace(/\s+/g, " ").trim();
    // The whole page, a keyframe or a nested rule names no part of it.
    if (!selector || /^(html|body|:root|\*|from|to|[\d.]+%)$/i.test(selector) || selector.includes("&")) continue;
    if (selector.length > 200 || /[<>]\s*$|^[>+~]/.test(selector)) continue;
    out.push(selector);
  }
  return out;
}

// ---- HTML and components ----

/** Whether the end of `before` is inside a <style> or <script> element. */
function embeddedIn(before: string): "style" | "script" | null {
  const lower = before.toLowerCase();
  for (const tag of ["style", "script"] as const) {
    const open = lower.lastIndexOf(`<${tag}`);
    if (open !== -1 && open > lower.lastIndexOf(`</${tag}`)) return tag;
  }
  return null;
}

function looksLikeCode(window: string): boolean {
  return !/<[a-zA-Z]/.test(window) && /[;{}()=]/.test(window);
}

function markupHints(window: string, texts: string[], selectors: string[]): void {
  for (const match of window.matchAll(/\bid\s*=\s*["']([^"'{}$]+)["']/g)) selectors.push(`[id="${cssString(match[1]!.trim())}"]`);
  for (const match of window.matchAll(/\bclass(?:Name)?\s*=\s*["']([^"'{}$]+)["']/g)) {
    const classes = match[1]!.split(/\s+/).filter((c) => /^[\w-]+$/.test(c)).slice(0, 3);
    if (classes.length) selectors.push(classes.map((c) => `[class~="${c}"]`).join(""));
  }
  const text = window
    .replace(/<!--[\s\S]*?(-->|$)/g, "\n")
    // A tag that began on an earlier line, and one that goes on to the next.
    .replace(/^[^<]*?>/, "\n")
    .replace(/<[^>]*$/, "\n")
    .replace(/<[^>]*>/g, "\n")
    .replace(/\{[^{}]*\}/g, "\n");
  for (const line of decodeEntities(text).split("\n")) {
    const phrase = normalize(line);
    if (isPhrase(phrase) && !/[{};=]|=>/.test(phrase)) texts.push(phrase);
  }
}

function scriptHints(window: string, texts: string[], selectors: string[]): void {
  for (const match of window.matchAll(/getElementById\(\s*["'`]([^"'`]+)["'`]/g)) selectors.push(`[id="${cssString(match[1]!)}"]`);
  for (const match of window.matchAll(/(?:querySelector(?:All)?|closest)\(\s*["'`]([^"'`$]+)["'`]/g)) selectors.push(...cleanSelectors(match[1]!));
  for (const match of window.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const value = match[2]!;
    // A path, an address, a class list or a selector, not words on the page.
    if (/^[.#/[]|:\/\/|^[\w-]+$|\$\{/.test(value)) continue;
    const phrase = normalize(decodeEntities(value.replace(/<[^>]*>/g, " ")));
    if (isPhrase(phrase)) texts.push(phrase);
  }
}

// ---- Markdown ----

function inFrontmatter(lines: string[], at: number): boolean {
  if (lines[0]?.trim() !== "---") return false;
  for (let i = 1; i < lines.length; i++) if (lines[i]!.trim() === "---") return at <= i;
  return false;
}

function markdownTexts(window: string): string[] {
  const out: string[] = [];
  for (const raw of window.split("\n")) {
    if (/^\s*(```|~~~|---\s*$|\|?\s*:?-{3,})/.test(raw)) continue;
    const line = raw
      .replace(/^\s*>\s*(\[![\w-]+\][+-]?)?/, "")
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/^\s*([-*+]|\d+[.)])\s+(\[.\]\s+)?/, "")
      .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, (_, target: string) => target.replace(/#.*$/, ""))
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/(^|\s)#[\w/-]+/g, " ")
      .replace(/[*_~`=]+/g, "");
    // A table's cells are each their own element on the page.
    for (const cell of line.split("|")) {
      const phrase = normalize(decodeEntities(cell));
      if (isPhrase(phrase)) out.push(phrase);
    }
  }
  return out;
}

// ---- Shared ----

/** Long enough to find without finding everything. */
function isPhrase(phrase: string): boolean {
  return phrase.length >= 3 && (phrase.match(/\p{L}/gu)?.length ?? 0) >= 3;
}

export function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function cssString(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Whether an edit's hints point at a review note's element: they share its
 * text, or name its selector. Used to send the companion to the note's own
 * pin while the agent works on what the note asked for.
 */
export function hintsMatchNote(hints: EditHints, element: { selector: string; text: string; name: string }): boolean {
  const own = [element.text, element.name].map(normalize).filter((t) => t.length >= 3);
  for (const text of hints.texts) {
    if (own.some((t) => t.includes(text) || (text.length >= 8 && text.includes(t)))) return true;
  }
  return hints.selectors.includes(element.selector);
}

/** `[id="x"]` as `#x`, `[class~="a"][class~="b"]` as `.a.b`. */
export function prettySelector(selector: string): string {
  return selector.replace(/\[id="([^"]+)"\]/g, "#$1").replace(/\[class~="([^"]+)"\]/g, ".$1");
}
