/**
 * Files a Claude session read or edited on its own: vault files nobody put
 * in the group. They're shown beside the group's notes (the sidebar's
 * "Claude also opened", a ring in the file explorer) and never added to
 * them; adding one is the user's call.
 *
 * Kept per terminal, since each terminal is one session and a /clear starts
 * it over; shown per group, merged over the group's terminals.
 */

import { covers } from "./groupEntries";

export type OpenedKind = "read" | "edited";

export interface OpenedFile {
  path: string;
  kind: OpenedKind;
  /** When it was last read or edited, for most-recent-first order. */
  at: number;
}

/** Records a read or an edit in one session's list. An edit outranks a
 *  read: a file Claude read and then changed stays "edited". */
export function recordOpened(list: Map<string, OpenedFile>, path: string, kind: OpenedKind, at: number): void {
  const before = list.get(path);
  list.set(path, { path, kind: before?.kind === "edited" ? "edited" : kind, at });
}

/**
 * A group's "Claude also opened": its sessions' lists merged, most recent
 * first, leaving out the group's own notes and what the user hid. A file
 * opened by two sessions shows once, as edited if either edited it.
 */
export function openedInGroup(lists: Iterable<Iterable<OpenedFile>>, notes: readonly string[], hidden: (path: string) => boolean): OpenedFile[] {
  const merged = new Map<string, OpenedFile>();
  for (const list of lists) {
    for (const file of list) {
      if (covers(notes, file.path) || hidden(file.path)) continue;
      const before = merged.get(file.path);
      if (!before) {
        merged.set(file.path, { ...file });
        continue;
      }
      merged.set(file.path, {
        path: file.path,
        kind: before.kind === "edited" || file.kind === "edited" ? "edited" : "read",
        at: Math.max(before.at, file.at),
      });
    }
  }
  return [...merged.values()].sort((a, b) => b.at - a.at);
}

/** How many the sidebar shows before "Show all N". */
export const OPENED_SHOWN = 5;
