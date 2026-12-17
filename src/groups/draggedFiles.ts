import { App, TAbstractFile, TFile, TFolder } from "obsidian";
import { folderEntry } from "./groupEntries";

/** Obsidian's drag state, while a file, several files or a tab is being
 *  dragged from the file explorer or a tab header. Not in the public
 *  typings, so every reach is feature-detected. */
interface DragManagerInternals {
  dragManager?: { draggable?: { type?: unknown; file?: unknown; files?: unknown } | null };
}

/** Dragging a folder from Obsidian's file explorer puts its plain
 *  vault-relative path on `text/plain`, but dragging a *file* puts an
 *  `obsidian://open?vault=...&file=...` deep link there instead (so
 *  dropping it into another app gives a clickable link back into the
 *  vault). Unwraps that URI back to the vault-relative path it encodes,
 *  so both drag sources can be resolved the same way afterwards. */
export function parseObsidianFileUri(text: string): string | null {
  if (!text.startsWith("obsidian://open?")) return null;
  try {
    return new URL(text).searchParams.get("file");
  } catch {
    return null;
  }
}

/** Whether what's being dragged is a vault file (or several): checked on
 *  dragover, when the drag's data can't be read yet. */
export function isVaultFileDrag(app: App): boolean {
  const type = (app as App & DragManagerInternals).dragManager?.draggable?.type;
  return type === "file" || type === "files" || type === "folder";
}

/** A dragged file's or folder's entry in a group's lists (see
 *  groupEntries.ts); null for the vault root. */
export function itemEntry(item: TAbstractFile): string | null {
  return item instanceof TFolder ? folderEntry(item.path) : item.path;
}

/**
 * The vault files and folders a drop carries: a folder dragged from the file
 * explorer, or a multi-selection holding some, as well as everything
 * draggedVaultFiles finds.
 */
export function draggedVaultItems(app: App, evt: DragEvent): TAbstractFile[] {
  const draggable = (app as App & DragManagerInternals).dragManager?.draggable;
  if (draggable?.type === "folder" && draggable.file instanceof TFolder) return [draggable.file];
  if (draggable?.type === "files" && Array.isArray(draggable.files)) {
    return draggable.files.filter((f): f is TAbstractFile => f instanceof TFile || f instanceof TFolder);
  }
  return draggedVaultFiles(app, evt);
}

/**
 * The vault files a drop carries: from Obsidian's drag state when there is
 * one (one file, or a multi-selection), else from the deep links on
 * `text/plain`, one per line. The deep link spells a file the way a
 * wiki-link does (no `.md`), hence the link-path fallback.
 */
export function draggedVaultFiles(app: App, evt: DragEvent): TFile[] {
  const draggable = (app as App & DragManagerInternals).dragManager?.draggable;
  if (draggable?.type === "file" && draggable.file instanceof TFile) return [draggable.file];
  if (draggable?.type === "files" && Array.isArray(draggable.files)) {
    return draggable.files.filter((f): f is TFile => f instanceof TFile);
  }
  const text = evt.dataTransfer?.getData("text/plain") ?? "";
  const files: TFile[] = [];
  for (const line of text.split("\n")) {
    const path = parseObsidianFileUri(line.trim());
    if (!path) continue;
    const found = app.vault.getAbstractFileByPath(path) ?? app.metadataCache.getFirstLinkpathDest(path, "");
    if (found instanceof TFile && !files.includes(found)) files.push(found);
  }
  return files;
}
