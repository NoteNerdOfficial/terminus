import { FuzzySuggestModal, Notice, TFile } from "obsidian";
import { covers } from "./groupEntries";
import { startPrompt } from "./groupNotesContext";
import type TerminusPlugin from "../main";

/**
 * A group can be linked to a note, which carries the work's status in one
 * frontmatter field, `status`. An Obsidian Bases view over that field gives
 * a board of the work without any UI here.
 *
 * Many vaults use `status` already, so Terminus only ever sets it when it's
 * missing (on linking) or when the user picks a value. Suggestions (see
 * main.ts) appear only for Terminus's own values, and nothing sets `done`
 * except the user.
 */
export const NOTE_STATUSES = ["active", "review", "parked", "done"] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

export function isNoteStatus(value: unknown): value is NoteStatus {
  return typeof value === "string" && (NOTE_STATUSES as readonly string[]).includes(value);
}

export function noteFile(plugin: TerminusPlugin, path: string | null): TFile | null {
  if (!path) return null;
  const file = plugin.app.vault.getAbstractFileByPath(path);
  return file instanceof TFile ? file : null;
}

/** The note's `status`, whatever it holds; null when there's none. */
export function noteStatus(plugin: TerminusPlugin, file: TFile): string | null {
  const value: unknown = plugin.app.metadataCache.getFileCache(file)?.frontmatter?.status;
  return typeof value === "string" ? value : null;
}

export async function setNoteStatus(plugin: TerminusPlugin, file: TFile, status: NoteStatus): Promise<void> {
  try {
    await plugin.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      frontmatter.status = status;
    });
  } catch (err) {
    new Notice(`Terminus: couldn't update ${file.basename}'s status: ${String(err)}`);
  }
}

/** Links a note to a group, giving it `status: active` if it has no status. */
export async function linkNote(plugin: TerminusPlugin, groupId: string, file: TFile): Promise<void> {
  plugin.groupStore.setNote(groupId, file.path);
  // A linked note names the group, unless the user named it.
  plugin.groupStore.autoName(groupId, file.basename, "note");
  if (noteStatus(plugin, file) !== null) return;
  try {
    await plugin.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      frontmatter.status ??= "active";
    });
  } catch (err) {
    new Notice(`Terminus: linked ${file.basename}, but couldn't add its status: ${String(err)}`);
  }
}

/** Opens a group's note in a tab that belongs to the group. */
export async function openGroupNote(plugin: TerminusPlugin, groupId: string): Promise<void> {
  const file = noteFile(plugin, plugin.groupStore.get(groupId)?.note ?? null);
  if (!file) return;
  const leaf = plugin.app.workspace.getLeaf("tab");
  await leaf.openFile(file);
  plugin.groups.addTabToGroup(leaf, groupId);
}

/**
 * "Start Claude on this note" / "on these notes": a new Terminus group with
 * those notes, the first Markdown one its main note (which names the group),
 * and one terminal that starts `claude` with a first prompt typed in --
 * unsent, so the user reads and edits it before pressing Enter.
 */
export async function startClaudeOnNotes(plugin: TerminusPlugin, files: readonly TFile[]): Promise<void> {
  if (files.length === 0) return;
  const group = plugin.groupStore.create();
  const main = files.find((f) => f.extension === "md");
  // Linking names the group after the note.
  if (main) await linkNote(plugin, group.id, main);
  plugin.groupStore.addNotes(group.id, files.map((f) => f.path));
  const prompt = startPrompt(
    files.map((f) => f.path),
    plugin.settings.multiAgent.tellClaudeGroupNotes
  );
  await plugin.groups.newTerminal(group.id, true, { command: "claude", prompt });
  await plugin.groups.selectGroup(group.id);
}

export function startClaudeOnNote(plugin: TerminusPlugin, file: TFile): Promise<void> {
  return startClaudeOnNotes(plugin, [file]);
}

/** The notes `main` links to that aren't already in the group: what "Add
 *  the notes it links to" adds. Any file type, in link order. */
export function linkedNotesNotInGroup(plugin: TerminusPlugin, groupId: string, main: TFile): TFile[] {
  const files = plugin.groupStore.notesOf(groupId);
  const ignored = plugin.groupStore.ignoredOf(groupId);
  const links = Object.keys(plugin.app.metadataCache.resolvedLinks[main.path] ?? {});
  return links
    .map((path) => plugin.app.vault.getAbstractFileByPath(path))
    .filter((f): f is TFile => f instanceof TFile && f.path !== main.path && !covers(files, f.path) && !covers(ignored, f.path));
}

/** Picks a note to link to a group. */
export class NoteSuggestModal extends FuzzySuggestModal<TFile> {
  constructor(
    plugin: TerminusPlugin,
    private onPick: (file: TFile) => void
  ) {
    super(plugin.app);
    this.setPlaceholder("Main note for this Terminus group");
  }

  getItems(): TFile[] {
    return this.app.vault.getMarkdownFiles();
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.onPick(file);
  }
}
