import { FuzzySuggestModal, Menu, Notice, SuggestModal, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import { pathJoin, pathRelative } from "terminus-node-bridge";
import { titleFromFolder } from "./groupNaming";
import { TerminalView } from "../views/TerminalView";
import { isOpenGroup, type TerminalGroup } from "../state/GroupStore";
import { openTerminalColorPicker } from "../terminal/TerminalColorPicker";
import {
  linkedNotesNotInGroup,
  linkNote,
  NOTE_STATUSES,
  NoteStatus,
  noteFile,
  noteStatus,
  NoteSuggestModal,
  openGroupNote,
  setNoteStatus,
  startClaudeOnNotes,
} from "./groupNotes";
import { GroupSuggestModal } from "./GroupSuggestModal";
import { covers, folderEntry } from "./groupEntries";
import { forkCommand } from "./forkSession";
import { resolveSnoozePresets, wakeLabel, type SnoozePreset } from "./snoozePresets";
import { TerminusMenu, type MenuLike } from "../views/TerminusMenu";
import type TerminusPlugin from "../main";

/**
 * Every group menu in one place, so the same action has the same name
 * wherever it appears: "Move to <group>", "Move to new group" and "Remove
 * from group" on a terminal row's ⋯, a terminal tab's menu, a note tab's menu and
 * the "Move tab to group…" command; the file explorer's "Start Claude on
 * these notes" and "Add to Terminus group"; and one short menu for a group
 * itself.
 *
 * In Obsidian's own menus (the file explorer, a tab's menu) a group is
 * always a "Terminus group": Obsidian and other plugins have groups of
 * their own. Terminus's sidebar can say just "group".
 */

/** Which kind of menu the items go into (see above). */
export type MenuHost = "obsidian" | "terminus";

function groupLabel(host: MenuHost, group: TerminalGroup): string {
  return host === "obsidian" ? `Terminus group “${group.name}”` : group.name;
}

/** The vault path a (non-terminal) tab shows, if any. */
function tabPath(leaf: WorkspaceLeaf): string | null {
  const file = (leaf.getViewState().state as { file?: unknown } | undefined)?.file;
  return typeof file === "string" ? file : null;
}

/** What's being moved: terminals (from the sidebar or a terminal tab), or
 *  one non-terminal tab. */
export type MoveSubject = { terminals: TerminalView[] } | { tab: WorkspaceLeaf };

function subjectGroup(plugin: TerminusPlugin, subject: MoveSubject): string | null | undefined {
  if ("tab" in subject) {
    const id = (subject.tab as WorkspaceLeaf & { id?: string }).id;
    return id ? (plugin.groupStore.tabGroup(id) ?? null) : null;
  }
  const groups = new Set(subject.terminals.map((t) => t.groupId ?? null));
  // Several terminals from different groups have no single current group.
  return groups.size === 1 ? [...groups][0] : undefined;
}

/** Moves the subject into a group, or (null) out of any. A note tab
 *  takes its note with it: out of the group it leaves, into the one it
 *  joins (see groupTabNotes). */
export function moveSubject(plugin: TerminusPlugin, subject: MoveSubject, target: string | null): void {
  if (!("tab" in subject)) {
    plugin.groups.moveTerminals(subject.terminals, target);
    return;
  }
  const current = subjectGroup(plugin, subject);
  const path = tabPath(subject.tab);
  if (current && path && current !== target) plugin.groups.removeNoteFromGroup(current, path);
  plugin.groups.addTabToGroup(subject.tab, target, true);
}

/** Moves terminals into a new group and puts its name up for renaming. A
 *  group needs a terminal, so a note tab can't start one. */
export function moveToNewGroup(plugin: TerminusPlugin, terminals: TerminalView[]): void {
  void plugin.groups.createGroup(terminals).then(async (group) => (await plugin.revealSidebar())?.startRename(group.id));
}

/** "Move to <group>" for each group, "Move to new group" (terminals only)
 *  and "Remove from group" when it's in one. Into a Terminus menu or one
 *  of Obsidian's (a terminal tab's, the file menu). */
export function addMoveItems(menu: MenuLike, plugin: TerminusPlugin, subject: MoveSubject, onDone?: () => void, host: MenuHost = "terminus"): void {
  const current = subjectGroup(plugin, subject);
  const done = (fn: () => void) => () => {
    onDone?.();
    fn();
  };
  for (const group of plugin.groupStore.list()) {
    menu.addItem((item) => {
      item
        .setTitle(`Move to ${groupLabel(host, group)}`)
        .setIcon("folder-input")
        .setChecked(current === group.id)
        .onClick(done(() => moveSubject(plugin, subject, group.id)));
      // In the group's colour, as its folder is in the sidebar.
      item.setIconColor?.(group.color);
    });
  }
  if ("terminals" in subject) {
    menu.addItem((item) =>
      item
        .setTitle(host === "obsidian" ? "Move to new Terminus group" : "Move to new group")
        .setIcon("folder-plus")
        .onClick(done(() => moveToNewGroup(plugin, subject.terminals)))
    );
  }
  if (current) {
    menu.addItem((item) =>
      item
        .setTitle(host === "obsidian" ? "Remove from Terminus group" : "Remove from group")
        .setIcon("folder-output")
        .onClick(done(() => moveSubject(plugin, subject, null)))
    );
  }
}

/** "Fork session": a new terminal in the same group continuing from this
 *  terminal's Claude session. Only for a terminal with a running session
 *  whose id is known; a plain shell has nothing to fork. */
export function addForkItem(menu: MenuLike, plugin: TerminusPlugin, view: TerminalView): boolean {
  const session = plugin.agentSessionStore.get(view.hookToken);
  if (!session?.running || !forkCommand(session.sessionId)) return false;
  menu.addItem((item) => {
    item
      .setTitle("Fork session")
      .setIcon("git-fork")
      .onClick(() => void plugin.groups.forkSession(view));
    item.setDescription?.("Continue this conversation in a new terminal");
  });
  return true;
}

/** "Send to a new terminal…": a task for a new Claude session beside this
 *  one. Only for a terminal with a running session. */
export function addDelegateItem(menu: MenuLike, plugin: TerminusPlugin, view: TerminalView): boolean {
  if (!plugin.agentSessionStore.get(view.hookToken)?.running) return false;
  menu.addItem((item) => {
    item
      .setTitle("Send to a new terminal…")
      .setIcon("corner-down-right")
      .onClick(() => void plugin.sendToNewTerminal(view));
    item.setDescription?.("A new session with a task; its result comes back here");
  });
  return true;
}

/**
 * A file's Terminus items in Obsidian's file menu, together in one section.
 * From the file explorer (or anywhere without a tab): "Start Claude on this
 * note" and the add/remove items. From a tab's own menu: "Start Claude on
 * this note" and the move items, since a tab moves with its note.
 */
export function addNoteMenuItems(menu: Menu, plugin: TerminusPlugin, file: { path: string; extension: string }, leaf?: WorkspaceLeaf): void {
  const note = noteFile(plugin, file.path);
  if (!note) return;
  const hasGroups = plugin.groupStore.list().length > 0;
  const startable = note.extension === "md";
  const movable = !!leaf && !(leaf.view instanceof TerminalView) && hasGroups;
  // From the explorer, with a group, there's always an add or a remove item.
  const groupItems = !leaf && hasGroups;
  // Nothing to add (a PDF with no groups, say): no lone separator either.
  if (!startable && !movable && !groupItems) return;
  menu.addSeparator();
  if (startable) {
    menu.addItem((item) =>
      item
        .setTitle("Start Claude on this note")
        .setIcon("square-terminal")
        .onClick(() => void startClaudeOnNotes(plugin, [note]))
    );
  }
  if (groupItems) addGroupNoteItems(menu, plugin, [note.path]);
  else if (movable && leaf) addMoveItems(menu, plugin, { tab: leaf }, undefined, "obsidian");
}

/** Several files or folders selected in the file explorer (Obsidian's
 *  `files-menu`). Claude is started on the files among them. */
export function addFilesMenuItems(menu: Menu, plugin: TerminusPlugin, items: readonly (TFile | TFolder)[]): void {
  const files = items.filter((item): item is TFile => item instanceof TFile);
  const entries = items.map((item) => (item instanceof TFolder ? folderEntry(item.path) : item.path)).filter((e): e is string => e !== null);
  const groupItems = plugin.groupStore.list().length > 0 && entries.length > 0;
  if (files.length === 0 && !groupItems) return;
  menu.addSeparator();
  if (files.length > 0) {
    menu.addItem((item) =>
      item
        .setTitle(files.length === 1 ? "Start Claude on this file" : `Start Claude on these ${files.length} files`)
        .setIcon("square-terminal")
        .onClick(() => void startClaudeOnNotes(plugin, files))
    );
  }
  if (groupItems) addGroupNoteItems(menu, plugin, entries);
}

/** A folder's Terminus items in Obsidian's file menu: add it to a group (it
 *  stands for everything in it), take it out, or have a group ignore it. */
export function addFolderMenuItems(menu: Menu, plugin: TerminusPlugin, folder: TFolder): void {
  const entry = folderEntry(folder.path);
  if (!entry || plugin.groupStore.list().length === 0) return;
  menu.addSeparator();
  addGroupNoteItems(menu, plugin, [entry]);
}

/**
 * "Add to Terminus group “<selected group>”", "Add to Terminus group…" (any
 * group) and "Remove from Terminus group “<name>”" for each group the files
 * are in; then "Tell Claude in Terminus group “<selected group>” to ignore
 * it", and "Stop ignoring in …" for each group ignoring them. Adding doesn't open a tab: the notes show in the group's card as
 * "not open".
 */
function addGroupNoteItems(menu: Menu, plugin: TerminusPlugin, paths: readonly string[]): void {
  const { groupStore } = plugin;
  const groups = groupStore.list();
  if (groups.length === 0) return;
  // In a folder the group has counts as in the group.
  const missingFrom = (group: TerminalGroup) => paths.some((p) => !covers(group.notes, p));
  const active = groupStore.get(groupStore.activeGroupId);
  if (active && missingFrom(active)) {
    menu.addItem((item) => {
      item
        .setTitle(`Add to ${groupLabel("obsidian", active)}`)
        .setIcon("folder-input")
        .onClick(() => groupStore.addNotes(active.id, paths));
    });
  }
  if (groups.some((g) => g.id !== active?.id && missingFrom(g))) {
    menu.addItem((item) =>
      item
        .setTitle("Add to Terminus group…")
        .setIcon("folder-input")
        .onClick(() =>
          new GroupSuggestModal(plugin, "Add to Terminus group", { mode: "move" }, (choice) => {
            if (choice.kind === "group" && choice.target) groupStore.addNotes(choice.target, paths);
          }).open()
        )
    );
  }
  for (const group of groups) {
    const inIt = paths.filter((p) => group.notes.includes(p));
    if (inIt.length === 0) continue;
    menu.addItem((item) => {
      item
        .setTitle(`Remove from ${groupLabel("obsidian", group)}`)
        .setIcon("folder-output")
        .onClick(() => inIt.forEach((p) => plugin.groups.removeNoteFromGroup(group.id, p)));
    });
  }
  // Ignoring: offered for the selected group, undone for any group.
  if (active && paths.some((p) => !active.ignored.includes(p))) {
    menu.addItem((item) =>
      item
        .setTitle(`Tell Claude in ${groupLabel("obsidian", active)} to ignore ${paths.length === 1 ? "it" : "them"}`)
        .setIcon("ban")
        .onClick(() => groupStore.ignore(active.id, [...paths]))
    );
  }
  for (const group of groups) {
    const ignored = paths.filter((p) => group.ignored.includes(p));
    if (ignored.length === 0) continue;
    menu.addItem((item) =>
      item
        .setTitle(`Stop ignoring in ${groupLabel("obsidian", group)}`)
        .setIcon("undo-2")
        .onClick(() => ignored.forEach((p) => groupStore.unignore(group.id, p)))
    );
  }
}

/** A group's own menu, kept short: rename, folder, colour, its note, close.
 *  Colour and note status open pickers rather than listing every choice;
 *  the colour picker opens beside `anchor`, the group's row. */
export function showGroupMenu(
  evt: MouseEvent,
  plugin: TerminusPlugin,
  group: TerminalGroup,
  anchor: HTMLElement,
  actions: { rename: () => void; close: () => void }
): void {
  const menu = new TerminusMenu();
  menu.addItem((item) => item.setTitle("Rename").setIcon("pencil").onClick(actions.rename));
  menu.addItem((item) =>
    item
      .setTitle("Set folder…")
      .setIcon("folder")
      .onClick(() => new FolderSuggestModal(plugin, (folder) => setGroupFolder(plugin, group.id, folder)).open())
  );
  menu.addItem((item) =>
    item
      .setTitle("Colour…")
      .setIcon("palette")
      // "None" in the shared picker leaves the colour as it is: a group
      // always has one.
      .onClick(() => openTerminalColorPicker(anchor, group.color, (color) => color && plugin.groups.setGroupColor(group.id, color)))
  );
  menu.addSeparator();
  // The main note names the group and carries its status; it's also the
  // first of the group's notes.
  const note = noteFile(plugin, group.note);
  const pickMain = () => new NoteSuggestModal(plugin, (file) => void linkNote(plugin, group.id, file)).open();
  if (note) {
    menu.addItem((item) => item.setTitle("Open main note").setIcon("file-text").onClick(() => void openGroupNote(plugin, group.id)));
    menu.addItem((item) =>
      item
        .setTitle("Note status…")
        .setIcon("list-checks")
        .onClick(() => new NoteStatusModal(plugin, noteStatus(plugin, note), (status) => void setNoteStatus(plugin, note, status)).open())
    );
    const linked = linkedNotesNotInGroup(plugin, group.id, note);
    if (linked.length > 0) {
      menu.addItem((item) =>
        item
          .setTitle(`Add the ${linked.length === 1 ? "file" : `${linked.length} files`} “${note.basename}” links to`)
          .setIcon("link")
          .onClick(() => plugin.groupStore.addNotes(group.id, linked.map((f) => f.path)))
      );
    }
    menu.addItem((item) => item.setTitle("Change main note…").setIcon("star").onClick(pickMain));
    // It stays one of the group's notes.
    menu.addItem((item) => item.setTitle("Clear main note").setIcon("star-off").onClick(() => plugin.groupStore.setNote(group.id, null)));
  } else {
    menu.addItem((item) => item.setTitle("Set main note…").setIcon("star").onClick(pickMain));
  }
  menu.addSeparator();
  if (isOpenGroup(group)) {
    const open = plugin.groupStore.list().filter(isOpenGroup);
    const index = open.findIndex((g) => g.id === group.id);
    menu.addItem((item) =>
      item.setTitle("Move up").setIcon("arrow-up").setDisabled(index <= 0).onClick(() => plugin.groupStore.shiftGroup(group.id, -1))
    );
    menu.addItem((item) =>
      item.setTitle("Move down").setIcon("arrow-down").setDisabled(index === open.length - 1).onClick(() => plugin.groupStore.shiftGroup(group.id, 1))
    );
    menu.addSeparator();
  }
  if (group.snoozedUntil !== null) {
    menu.addItem((item) => item.setTitle("Wake now").setIcon("alarm-clock-off").onClick(() => plugin.groups.unsnoozeGroup(group.id)));
  } else if (group.settledAt === null) {
    menu.addItem((item) =>
      item
        .setTitle("Snooze…")
        .setIcon("alarm-clock")
        .setDisabled(!plugin.groups.canSnooze(group.id))
        .onClick(() => new SnoozeModal(plugin, group).open())
    );
  }
  if (group.settledAt !== null) {
    menu.addItem((item) => item.setTitle("Reopen").setIcon("undo-2").onClick(() => plugin.groups.unsettleGroup(group.id)));
  } else {
    menu.addItem((item) =>
      item
        .setTitle("Settle")
        .setIcon("check-circle-2")
        .setDisabled(!plugin.groups.canSettle(group.id))
        .onClick(() => plugin.groups.settleGroup(group.id))
    );
  }
  menu.addItem((item) => item.setTitle("Close group").setIcon("x").onClick(actions.close));
  menu.showAtMouseEvent(evt);
}

/** "Snooze until…": the presets, each with when it would wake. */
class SnoozeModal extends SuggestModal<SnoozePreset> {
  constructor(
    private plugin: TerminusPlugin,
    private group: TerminalGroup
  ) {
    super(plugin.app);
    this.setPlaceholder(`Snooze ${group.name} until`);
  }

  getSuggestions(query: string): SnoozePreset[] {
    const q = query.trim().toLowerCase();
    return resolveSnoozePresets(new Date()).filter((p) => p.label.toLowerCase().includes(q));
  }

  renderSuggestion(preset: SnoozePreset, el: HTMLElement): void {
    el.addClass("terminus-switcher-item");
    el.createSpan({ cls: "terminus-switcher-name", text: preset.label });
    el.createSpan({ cls: "terminus-switcher-meta", text: wakeLabel(preset.until) });
  }

  onChooseSuggestion(preset: SnoozePreset): void {
    if (!this.plugin.groups.snoozeGroup(this.group.id, preset.until)) new Notice("Terminus: a session in this group needs you");
  }
}

/** Sets where a group's new terminals start; a folder other than the vault
 *  root can also name an unnamed group (see groupNaming.ts). */
function setGroupFolder(plugin: TerminusPlugin, groupId: string, folder: string | null): void {
  plugin.groupStore.setFolder(groupId, folder);
  const relative = folder ? pathRelative(plugin.getVaultBasePath(), folder) : null;
  plugin.groupStore.autoName(groupId, titleFromFolder(relative), "folder");
}

/** The "Move tab to group…" command: whatever tab was last active. */
export function moveTabCommand(plugin: TerminusPlugin, leaf: WorkspaceLeaf): void {
  const terminal = leaf.view instanceof TerminalView ? leaf.view : null;
  const subject: MoveSubject = terminal ? { terminals: [terminal] } : { tab: leaf };
  const inGroup = !!subjectGroup(plugin, subject);
  new GroupSuggestModal(plugin, "Move this tab to", { mode: "move", offerNew: !!terminal, offerRemove: inGroup }, (choice) => {
    if (choice.kind === "new") {
      if (terminal) moveToNewGroup(plugin, [terminal]);
      return;
    }
    moveSubject(plugin, subject, choice.target);
  }).open();
}

class NoteStatusModal extends SuggestModal<NoteStatus> {
  constructor(
    plugin: TerminusPlugin,
    private current: string | null,
    private onPick: (status: NoteStatus) => void
  ) {
    super(plugin.app);
    this.setPlaceholder("Note status");
  }

  getSuggestions(query: string): NoteStatus[] {
    return NOTE_STATUSES.filter((s) => s.includes(query.trim().toLowerCase()));
  }

  renderSuggestion(status: NoteStatus, el: HTMLElement): void {
    el.setText(status === this.current ? `${status} (current)` : status);
  }

  onChooseSuggestion(status: NoteStatus): void {
    this.onPick(status);
  }
}

/** Picks a vault folder for a group's new terminals to start in. */
class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
  constructor(
    private plugin: TerminusPlugin,
    private onPick: (absolutePath: string | null) => void
  ) {
    super(plugin.app);
    this.setPlaceholder("Folder new terminals in this group start in");
  }

  getItems(): TFolder[] {
    return this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder);
  }

  getItemText(folder: TFolder): string {
    return folder.isRoot() ? "/ (vault)" : folder.path;
  }

  onChooseItem(folder: TFolder): void {
    this.onPick(folder.isRoot() ? null : pathJoin(this.plugin.getVaultBasePath(), folder.path));
  }
}
