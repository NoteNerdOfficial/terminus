/**
 * The entries of a Terminus group's two lists, its files and the files its
 * sessions are to ignore. An entry is a vault path: a file's, or a folder's
 * with a trailing "/" ("Specs/"), which stands for everything under it.
 * Stored that way, a folder follows renames and deletes with the same
 * prefix rule as the files in it (see GroupStore.noteMoved). Pure, so it's
 * tested without Obsidian.
 */

/** A folder's entry: its vault path and a trailing "/". The vault root
 *  isn't one: a group of "everything" tells Claude nothing. */
export function folderEntry(folderPath: string): string | null {
  const trimmed = folderPath.replace(/^\/+|\/+$/g, "");
  return trimmed.length > 0 ? `${trimmed}/` : null;
}

export function isFolderEntry(entry: string): boolean {
  return entry.endsWith("/");
}

/** A folder entry's vault path, without the "/"; a file's as it is. */
export function entryPath(entry: string): string {
  return isFolderEntry(entry) ? entry.slice(0, -1) : entry;
}

/** The longest entry that takes in `path`: the path itself, or the deepest
 *  folder it sits under. Null when none does. */
export function closestEntry(entries: readonly string[], path: string): string | null {
  let best: string | null = null;
  for (const entry of entries) {
    const takesIn = entry === path || (isFolderEntry(entry) && path.startsWith(entry));
    if (takesIn && (best === null || entry.length > best.length)) best = entry;
  }
  return best;
}

/** Whether a list takes in a path, itself or by a folder. */
export function covers(entries: readonly string[], path: string): boolean {
  return closestEntry(entries, path) !== null;
}

/**
 * Whether a file is ignored: the closer of the two lists' entries decides,
 * so a file added on its own is used even inside an ignored folder, and a
 * file ignored on its own stays ignored inside a folder that's in the
 * group. The same entry can't be in both lists.
 */
export function isIgnored(path: string, files: readonly string[], ignored: readonly string[]): boolean {
  const ignoredBy = closestEntry(ignored, path);
  if (ignoredBy === null) return false;
  const usedBy = closestEntry(files, path);
  return usedBy === null || ignoredBy.length > usedBy.length;
}

/** What a row or an offer calls an entry: a file's name without folder or
 *  extension, a folder's name with its "/". */
export function entryName(entry: string): string {
  const path = entryPath(entry);
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (isFolderEntry(entry)) return `${name}/`;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
