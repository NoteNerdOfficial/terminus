/**
 * What a Claude session in a Terminus group is told about the group's
 * notes: the whole list when a session starts (SessionStart: a new session,
 * a /clear, a resume, a compaction), and only what changed since then with
 * each message the user sends (UserPromptSubmit). Both hooks' output goes
 * into the session's context as is.
 *
 * Paths only, never content: Claude reads a note when it bears on the
 * request. Pure, so it's tested without Obsidian.
 */

import { closestEntry, isFolderEntry, isIgnored } from "./groupEntries";

/** More than this and the list is cut, pointing at the sidebar for the rest:
 *  a group's notes should never be able to flood a session's context. */
export const MAX_LISTED_NOTES = 50;

/** How a vault path is shown to Claude (see notePathDisplay). */
export type NotePathDisplay = (vaultPath: string) => string;

/**
 * Shows vault paths the way the session can open them: relative to its
 * working folder when the note is inside it, else absolute. A session started
 * in a group's folder (not the vault root) would misread a vault-relative
 * path.
 */
export function notePathDisplay(vaultBase: string, sessionCwd: string | null): NotePathDisplay {
  const base = trimSlash(vaultBase);
  const cwd = sessionCwd ? trimSlash(sessionCwd) : base;
  return (vaultPath) => {
    const absolute = `${base}/${vaultPath}`;
    if (cwd === base) return vaultPath;
    return absolute.startsWith(`${cwd}/`) ? absolute.slice(cwd.length + 1) : absolute;
  };
}

/** The whole list, for SessionStart. Null when the group has no notes. */
export function composeNotesContext(notes: readonly string[], display: NotePathDisplay): string | null {
  if (notes.length === 0) return null;
  return [
    "The user is working on these files, listed in their Terminus group. Read one when it bears on the request; don't read them all up front:",
    ...listed(notes, display),
  ].join("\n");
}

/** What changed since the session was last told, for UserPromptSubmit.
 *  Null when nothing did. */
export function composeNotesDelta(told: readonly string[], current: readonly string[], display: NotePathDisplay): string | null {
  const { added, removed } = diffNotes(told, current);
  if (added.length === 0 && removed.length === 0) return null;
  return [
    "The user changed the files in their Terminus group:",
    ...cap(added, (p) => `+ ${shown(p, display)}`),
    ...cap(removed, (p) => `- ${shown(p, display)} (no longer part of the work)`),
  ].join("\n");
}

/** The files to ignore, for SessionStart. Null when there are none. */
export function composeIgnoredContext(ignored: readonly string[], display: NotePathDisplay): string | null {
  if (ignored.length === 0) return null;
  return [
    "The user asked you to ignore these files for this work, listed in their Terminus group. Don't read them or rely on what they say, even where another file points to them:",
    ...listed(ignored, display),
  ].join("\n");
}

/** What changed in the files to ignore since the session was last told,
 *  for UserPromptSubmit. Null when nothing did. */
export function composeIgnoredDelta(told: readonly string[], current: readonly string[], display: NotePathDisplay): string | null {
  const { added, removed } = diffNotes(told, current);
  if (added.length === 0 && removed.length === 0) return null;
  return [
    "The user changed which files to ignore in their Terminus group:",
    ...cap(added, (p) =>
      isFolderEntry(p)
        ? `+ ${display(p)} (a folder: ignore everything in it; don't read its files or rely on what they say, including anything you already took from them)`
        : `+ ${display(p)} (ignore it: don't read it or rely on what it says, including anything you already took from it)`
    ),
    ...cap(removed, (p) => `- ${display(p)} (${isFolderEntry(p) ? "a folder, " : ""}no longer ignored; use it if it bears on the request)`),
  ].join("\n");
}

/**
 * The Read hook's answer when Claude goes to read a file the user asked the
 * group's sessions to ignore, on its own or by its folder: Claude Code's
 * PreToolUse decision, refusing the read, with the reason Claude is shown.
 * Null for any other file, which the hook lets through by answering
 * nothing. A file in the group's files closer than the ignored entry (one
 * added on its own inside an ignored folder) is let through.
 */
export function ignoredReadDenial(
  vaultPath: string | null,
  files: readonly string[],
  ignored: readonly string[],
  display: NotePathDisplay
): string | null {
  if (vaultPath === null || !isIgnored(vaultPath, files, ignored)) return null;
  const entry = closestEntry(ignored, vaultPath) ?? vaultPath;
  const what = entry === vaultPath ? display(vaultPath) : `${display(vaultPath)}, which is in ${display(entry)}`;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `The user asked you to ignore ${what} (listed under Ignored in their Terminus group), so Terminus stopped this read. Work without it; if you really need it, ask the user to stop ignoring it.`,
    },
  });
}

/** Notes in `current` but not `told`, and the other way round, each in
 *  its list's order. */
export function diffNotes(told: readonly string[], current: readonly string[]): { added: string[]; removed: string[] } {
  const was = new Set(told);
  const now = new Set(current);
  return { added: current.filter((p) => !was.has(p)), removed: told.filter((p) => !now.has(p)) };
}

/**
 * The group's changes that some running session hasn't been told yet, for
 * the sidebar's "adding" and "removing" marks. `told` holds, for each running
 * Claude session in the group, what it was last told. A note is still being
 * added while any session hasn't heard of it, and still being removed while
 * any session still has it.
 */
export function pendingNoteChanges(current: readonly string[], told: readonly (readonly string[])[]): { adding: string[]; removing: string[] } {
  const adding = new Set<string>();
  const removing = new Set<string>();
  for (const list of told) {
    const { added, removed } = diffNotes(list, current);
    added.forEach((p) => adding.add(p));
    removed.forEach((p) => removing.add(p));
  }
  return { adding: current.filter((p) => adding.has(p)), removing: [...removing] };
}

/** Joins hook output from more than one source, dropping the empty ones. */
export function joinContext(...parts: (string | null | undefined)[]): string | null {
  const present = parts.filter((p): p is string => typeof p === "string" && p.trim().length > 0);
  return present.length > 0 ? present.join("\n\n") : null;
}

function listed(notes: readonly string[], display: NotePathDisplay): string[] {
  return cap(notes, (p) => `- ${shown(p, display)}`);
}

/** An entry as Claude sees it: a folder says it stands for what's in it. */
function shown(entry: string, display: NotePathDisplay): string {
  return isFolderEntry(entry) ? `${display(entry)} (a folder: everything in it)` : display(entry);
}

function cap(paths: readonly string[], line: (p: string) => string): string[] {
  const shown = paths.slice(0, MAX_LISTED_NOTES).map(line);
  const rest = paths.length - MAX_LISTED_NOTES;
  if (rest > 0) shown.push(`…and ${rest} more (listed in the Terminus sidebar)`);
  return shown;
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The first prompt "Start Claude on these notes" types (unsent) into the new
 * group's terminal. When the session is told the group's notes anyway, it
 * only needs to say what to work on; with that setting off, it names the
 * files so Claude still knows where to look.
 */
export function startPrompt(paths: readonly string[], toldAsContext: boolean): string {
  if (paths.length === 0) return "";
  if (!toldAsContext) {
    return paths.length === 1 ? `Read ${paths[0]} and let's work on it.` : `Read ${listWords(paths)} and let's work on them.`;
  }
  const names = paths.map(noteName);
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more files`] : names;
  return `Let's work on ${listWords(shown)}.`;
}

/** "a", "a and b", "a, b and c". */
function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A note's name as the file explorer shows it: no folder, no `.md`. */
function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/, "");
}
