/**
 * Following a review note's page when the file behind it is renamed,
 * moved or deleted. Plain string work on absolute paths and served
 * addresses, with nothing from Obsidian or Node, so it can be tested on
 * its own. AgentBrowser listens for the vault's events and applies these.
 */

import { parseServeRequest, SERVE_PREFIX } from "./policy";

/** Whether `path` is `folder` or inside it. Either slash counts, as a
 *  path from Windows has backslashes. */
export function isUnderPath(path: string, folder: string): boolean {
  if (path === folder) return true;
  const base = folder.replace(/[\\/]+$/, "");
  return base !== "" && (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`));
}

/** Where `path` is after the file or folder `from` became `to`, or null
 *  when it wasn't in it. */
export function movedPath(path: string, from: string, to: string): string | null {
  if (!isUnderPath(path, from)) return null;
  return to + path.slice(from.replace(/[\\/]+$/, "").length);
}

/** A served page after its file moved: its key, address and display path. */
export interface ServedMove {
  pageKey: string;
  href: string;
  pageUrl: string;
}

/**
 * A note's page in a served folder, after its file moved to `source` (an
 * absolute path): the same folder is still served at the same address, so
 * only the path below it changes. Null when the note isn't on a served
 * page, or the file left the folder, where no address reaches it.
 *
 * The folder's root is read off the note's key (`file:<root>/<relative>`),
 * with the relative path taken from its address (`/serve/<id>/<relative>`).
 */
export function servedPageMoved(note: { pageKey: string; href: string }, source: string): ServedMove | null {
  if (!note.pageKey.startsWith("file:")) return null;
  let url: URL;
  try {
    url = new URL(note.href);
  } catch {
    return null;
  }
  const request = parseServeRequest(url.pathname);
  if (request.kind !== "file") return null;
  const relative = request.wantsDirectory ? [...request.segments, INDEX_FILE].join("/") : request.segments.join("/");
  const key = note.pageKey.slice("file:".length);
  if (!key.endsWith(`/${relative}`)) return null;
  const root = key.slice(0, key.length - relative.length - 1);
  if (!isUnderPath(source, root) || source === root) return null;
  const moved = source.slice(root.replace(/[\\/]+$/, "").length + 1).replace(/\\/g, "/");
  const segments = moved.split("/");
  if (segments.some((segment) => segment === "" || segment.startsWith("."))) return null;
  // A folder's index stays addressed as its folder, as it was.
  const asFolder = request.wantsDirectory && segments[segments.length - 1] === INDEX_FILE;
  const shown = asFolder ? segments.slice(0, -1) : segments;
  const path = shown.map(encodeURIComponent).join("/") + (asFolder && shown.length ? "/" : "");
  return {
    pageKey: `file:${root}/${moved}`,
    href: `${url.origin}${SERVE_PREFIX}${request.siteId}/${path}`,
    pageUrl: `${lastSegment(root)}/${moved}`,
  };
}

const INDEX_FILE = "index.html";

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
