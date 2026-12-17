import { ItemView, Notice, setIcon, setTooltip, TFile, WorkspaceLeaf } from "obsidian";
import { TerminusMenu } from "./TerminusMenu";
import { pathBasename, pathRelative } from "terminus-node-bridge";
import { TerminalView } from "./TerminalView";
import { plainPreview } from "./AgentInboxView";
import type { OpenPlacement } from "../util/leafPlacement";
import { wakeLabel } from "../groups/snoozePresets";
import { guardRenderDuringPress } from "./renderGuard";
import { groupIcon, iconButton, iconLabel, makeActivatable } from "./uiHelpers";
import { isOpenGroup, type TerminalGroup } from "../state/GroupStore";
import type { GroupTarget } from "../groups/GroupController";
import { refreshTabPendingDot } from "../terminal/tabHeaderColor";
import { getGitBranch } from "../git/gitBranch";
import { COMMUNITY_PLUGIN_URL } from "../pluginVersion";
import { linkNote, noteFile, noteStatus, setNoteStatus } from "../groups/groupNotes";
import { addDelegateItem, addForkItem, addMoveItems, showGroupMenu } from "../groups/groupMenus";
import { draggedVaultItems, isVaultFileDrag, itemEntry } from "../groups/draggedFiles";
import { entryName, entryPath, isFolderEntry } from "../groups/groupEntries";
import { OPENED_SHOWN, type OpenedFile } from "../groups/claudeOpened";
import type TerminusPlugin from "../main";

export const TERMINUS_SIDEBAR_VIEW_TYPE = "terminus-sidebar";

/** A group's Files rows shown before "Show all N". */
const FILES_SHOWN = 8;

/** Drag payload: the hook tokens of the terminals being moved. */
const DRAG_TYPE = "application/x-terminus-terminals";
/** Drag payload when reordering: the id of the group being moved. */
const GROUP_DRAG_TYPE = "application/x-terminus-group";

/**
 * The Multi-agent experience's left sidebar: every terminal, under its group
 * or Ungrouped, with the groups' controls. Re-rendered on store and
 * workspace events; never polls, and never reads a terminal's view state.
 */
export class TerminusSidebarView extends ItemView {
  /** Terminals selected with ⌘/Ctrl/Shift-click, by hook token. */
  private selected = new Set<string>();
  /** The group whose name is being edited inline. */
  private renamingGroupId: string | null = null;
  /** Git branches read for groups with no Claude session, by folder. */
  private branchByFolder = new Map<string, { branch: string | null; at: number }>();
  /** The terminal token or group id whose × is asking "Close anyway?". */
  private confirmingClose: string | null = null;
  /** Emptying the view blurs a focused rename field, whose handler renders
   *  again; a render asked for mid-render waits until this one is done. */
  private rendering = false;
  private renderQueued = false;
  /** Set in onOpen: holds renders while a mouse button is down here. */
  private guardedRender: () => void = () => this.renderSafely();
  /** The terminal last used, highlighted in its row. Kept while the user
   *  works in the sidebar itself, which makes no terminal active. */
  private focusedToken: string | null = null;
  /** Whether the Snoozed and Done shelves are unfolded; folded by default. */
  private doneOpen = false;
  /** "Open outside groups" is folded until opened: most tabs are in no
   *  group, and the list is only there to pull one in. */
  private outsideOpen = false;
  /** Groups whose "Claude also opened" shows every file, not just the
   *  most recent few. */
  private readonly openedExpanded = new Set<string>();
  /** Folded sections the user opened ("<group id>:opened", ":ignored"). */
  private readonly sectionsOpen = new Set<string>();
  /** Groups whose Files shows every row, not just the first few. */
  private readonly filesExpanded = new Set<string>();
  private stuckFrame: number | null = null;
  private snoozedOpen = false;

  constructor(leaf: WorkspaceLeaf, private plugin: TerminusPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return TERMINUS_SIDEBAR_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Terminus";
  }

  getIcon(): string {
    return this.plugin.settings.ribbonIcon;
  }

  async onOpen(): Promise<void> {
    this.plugin.dedupeView(TERMINUS_SIDEBAR_VIEW_TYPE);
    this.plugin.groupStore.on("change", this.render);
    this.plugin.agentSessionStore.on("change", this.render);
    this.plugin.pendingChangesStore.on("change", this.render);
    this.guardedRender = guardRenderDuringPress(this, this.contentEl, () => this.renderSafely());
    // A group's row stays at the top while its card scrolls under it (CSS
    // sticky); this only rules a line under the one that's pinned.
    this.registerDomEvent(this.contentEl, "scroll", () => this.queueStuckPass());
    this.register(() => {
      if (this.stuckFrame !== null) window.cancelAnimationFrame(this.stuckFrame);
    });
    this.registerEvent(this.app.workspace.on("layout-change", this.render));
    // Only the highlight changes, in place: rebuilding here would swap out
    // the row under the pointer when a click is what made this pane
    // active, losing that click.
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refreshFocus()));
    const front = this.app.workspace.getMostRecentLeaf()?.view;
    this.focusedToken = front instanceof TerminalView ? front.hookToken : null;
    this.registerInterval(window.setInterval(() => this.refreshAges(), 60_000));
    this.render();
  }

  async onClose(): Promise<void> {
    this.plugin.groupStore.off("change", this.render);
    this.plugin.agentSessionStore.off("change", this.render);
    this.plugin.pendingChangesStore.off("change", this.render);
  }

  /** Starts editing a group's name, e.g. right after it's created. */
  startRename(groupId: string): void {
    this.renamingGroupId = groupId;
    this.render();
  }

  /** Every re-render goes through here (see renderGuard.ts). */
  render = (): void => this.guardedRender();

  /** Bold marks the one tab in front: a terminal, or a group's note. The
   *  main area's most recent leaf, so clicking into this sidebar (or any
   *  other side pane) doesn't clear it. */
  private refreshFocus(): void {
    this.refreshTabFocus();
    const front = this.app.workspace.getMostRecentLeaf()?.view;
    const token = front instanceof TerminalView ? front.hookToken : null;
    if (token === this.focusedToken) return;
    this.focusedToken = token;
    this.contentEl.querySelectorAll<HTMLElement>(".terminus-sidebar-terminal:not(.terminus-sidebar-tab)").forEach((row) => {
      row.toggleClass("is-focused", row.dataset.token === this.focusedToken);
    });
  }

  /** A group's note rows: the one whose tab is in front is bold, as the
   *  focused terminal is. */
  private refreshTabFocus(): void {
    const leaf: (WorkspaceLeaf & { id?: string }) | null = this.app.workspace.getMostRecentLeaf();
    const activeId = leaf?.id;
    this.contentEl.querySelectorAll<HTMLElement>(".terminus-sidebar-tab").forEach((row) => {
      row.toggleClass("is-focused", !!activeId && row.dataset.leaf === activeId);
    });
  }

  private renderSafely(): void {
    if (this.rendering) {
      this.renderQueued = true;
      return;
    }
    this.rendering = true;
    try {
      this.renderNow();
      this.refreshTabFocus();
      this.markStuck();
    } finally {
      this.rendering = false;
    }
    if (this.renderQueued) {
      this.renderQueued = false;
      window.setTimeout(this.render, 0);
    }
  }

  /** On a frame, so a fling doesn't measure once per scroll event. */
  private queueStuckPass(): void {
    if (this.stuckFrame !== null) return;
    this.stuckFrame = window.requestAnimationFrame(() => {
      this.stuckFrame = null;
      this.markStuck();
    });
  }

  /** Marks the group row that's pinned: its card's top has scrolled above
   *  the pane while the row still rests at the pane's top edge. */
  private markStuck(): void {
    const container = this.contentEl;
    // Sticky counts from inside the pane's padding, which a theme sets, so
    // the row would park a padding's worth down with rows showing above it
    // (as the Agent inbox found; see measureStickyOffsets there).
    const padding = Number.parseFloat(window.getComputedStyle(container).paddingTop) || 0;
    container.style.setProperty("--terminus-stick-top", `${-padding}px`);
    const top = container.getBoundingClientRect().top + container.clientTop;
    container.querySelectorAll<HTMLElement>(".terminus-sidebar-group-card > .terminus-sidebar-group-row").forEach((row) => {
      const card = row.parentElement;
      const stuck = !!card && container.scrollTop > 0 && card.getBoundingClientRect().top < top && Math.abs(row.getBoundingClientRect().top - top) < 1;
      row.toggleClass("is-stuck", stuck);
    });
  }

  private renderNow(): void {
    const container = this.contentEl;
    container.empty();
    container.addClass("terminus-sidebar");

    const groups = this.plugin.groupStore.list();
    const terminals = this.plugin.groups.terminals();
    // Selection only holds terminals that still exist.
    const live = new Set(terminals.map((t) => t.hookToken));
    for (const token of this.selected) if (!live.has(token)) this.selected.delete(token);

    this.renderHeader(container, terminals);
    const list = container.createDiv({ cls: "terminus-sidebar-list" });
    if (groups.length === 0 && terminals.length === 0) {
      this.renderEmpty(list);
    } else {
      const snoozed = groups.filter((group) => group.snoozedUntil !== null);
      const settled = groups.filter((group) => group.settledAt !== null);
      for (const group of groups.filter(isOpenGroup)) this.renderGroup(list, group, terminals.filter((t) => t.groupId === group.id));
      this.renderUngrouped(list, terminals.filter((t) => !t.groupId || !this.plugin.groupStore.get(t.groupId)));
      this.renderOutsideTabs(list);
      if (snoozed.length > 0) {
        this.renderShelf(list, terminals, {
          label: "Snoozed",
          groups: snoozed,
          open: this.snoozedOpen,
          toggle: () => (this.snoozedOpen = !this.snoozedOpen),
          detail: (group, count) => `${count} ${count === 1 ? "terminal" : "terminals"} · back ${wakeLabel(group.snoozedUntil ?? Date.now())}`,
          restoreLabel: "Wake now",
          restore: (group) => this.plugin.groups.unsnoozeGroup(group.id),
        });
      }
      if (settled.length > 0) {
        this.renderShelf(list, terminals, {
          label: "Done",
          groups: settled,
          open: this.doneOpen,
          toggle: () => (this.doneOpen = !this.doneOpen),
          detail: (group, count) => `${count} ${count === 1 ? "terminal" : "terminals"} · ${timeAgo(group.settledAt ?? Date.now())}`,
          restoreLabel: "Reopen",
          restore: (group) => this.plugin.groups.unsettleGroup(group.id),
        });
      }
    }

    refreshTabPendingDot(this.leaf, terminals.some((t) => this.status(t) === "needs-attention"));
  }

  /** Nothing open yet: say what the sidebar is for and how to start. */
  private renderEmpty(list: HTMLElement): void {
    const empty = list.createDiv({ cls: "terminus-sidebar-empty-state" });
    setIcon(empty.createDiv({ cls: "terminus-sidebar-empty-icon" }), "square-terminal");
    empty.createDiv({ cls: "terminus-sidebar-empty-title", text: "No terminals open" });
    empty.createDiv({
      cls: "terminus-sidebar-empty-text",
      text: "Open a terminal on its own, or start a group to keep the terminals for one piece of work together. Only the selected group's terminals show in the editor; the rest keep running.",
    });
  }

  private renderHeader(container: HTMLElement, terminals: TerminalView[]): void {
    const header = container.createDiv({ cls: "terminus-sidebar-header" });
    const brand = header.createDiv({ cls: "terminus-sidebar-brand" });
    brand.createSpan({ cls: "terminus-sidebar-title", text: "Terminus" });
    this.renderVersion(brand);

    const actions = header.createDiv({ cls: "terminus-sidebar-actions" });
    if (this.selected.size > 0) {
      actions.createSpan({ cls: "terminus-sidebar-selected", text: `${this.selected.size} selected` });
      actions.createEl("button", { text: "Group selected", cls: "mod-cta" }).addEventListener("click", () => {
        const views = terminals.filter((t) => this.selected.has(t.hookToken));
        this.selected.clear();
        void this.plugin.groups.createGroup(views).then((group) => this.startRename(group.id));
      });
      actions.createEl("button", { text: "Clear" }).addEventListener("click", () => {
        this.selected.clear();
        this.render();
      });
      return;
    }
    const plusButton = (label: string, tooltip: string) => {
      const button = actions.createEl("button", { cls: "terminus-sidebar-plus" });
      setIcon(button.createSpan(), "plus");
      button.createSpan({ text: label });
      setTooltip(button, tooltip);
      return button;
    };
    // Opens where the "Terminal placement" setting says, asking with the
    // ribbon's menu when it's "Always ask".
    const open = (placement: OpenPlacement) => void this.plugin.groups.newTerminal(null, true, undefined, placement);
    plusButton("Terminal", "New ungrouped terminal").addEventListener("click", (evt) => this.plugin.choosePlacement(evt, open));
    plusButton("Group", "New group, with a new terminal in it").addEventListener("click", () => {
      void this.plugin.groups.createGroup().then((group) => this.startRename(group.id));
    });
  }

  /** "v1.0.36", or "v1.0.36 · Update" as an accent link when GitHub has a
   *  newer release (only with "Check for updates" on); opens Terminus in
   *  Community plugins either way. */
  private renderVersion(parent: HTMLElement): void {
    const status = this.plugin.pluginVersionStatus();
    const outdated = status.state === "outdated";
    const link = parent.createEl("a", {
      cls: `terminus-sidebar-version${outdated ? " is-outdated" : ""}`,
      text: outdated ? `v${status.installed} · Update` : `v${status.installed}`,
      href: "#",
    });
    link.addEventListener("click", (evt) => {
      evt.preventDefault();
      window.open(COMMUNITY_PLUGIN_URL);
    });
    setTooltip(
      link,
      outdated
        ? `Version ${status.latest} is available. Open Community plugins to update.`
        : status.state === "current"
          ? "You're on the latest version."
          : this.plugin.settings.multiAgent.checkForUpdates
            ? "Check Community plugins for updates."
            : "Update checks are off (Settings → Terminus). Open Community plugins to check."
    );
  }

  private renderGroup(list: HTMLElement, group: TerminalGroup, members: TerminalView[]): void {
    const active = this.plugin.groupStore.activeGroupId === group.id;
    const section = list.createDiv({ cls: "terminus-sidebar-group terminus-sidebar-group-card" });
    section.style.setProperty("--terminus-group-color", group.color);
    section.toggleClass("is-active", active);
    const row = section.createDiv({ cls: "terminus-sidebar-group-row" });
    row.toggleClass("is-active", active);
    this.makeDropTarget(row, group.id);
    this.makeNoteDropTarget(section, group.id);
    this.makeReorderable(section, row, group.id);
    makeActivatable(row, () => void this.plugin.groups.selectGroup(group.id), (evt) => this.showGroupMenu(evt, group, row));
    row.setAttr("aria-current", active ? "true" : "false");
    this.renderFoldChevron(row, group.id, group.collapsed);

    // A group's colour is a folder; a terminal's is a stroke, like its tab.
    groupIcon(row);
    if (this.renamingGroupId === group.id) {
      this.renderRenameInput(row, group);
    } else {
      const name = row.createSpan({ cls: "terminus-sidebar-group-name", text: group.name });
      name.addEventListener("dblclick", (evt) => {
        evt.stopPropagation();
        this.startRename(group.id);
      });
    }
    const needsAttention = members.some((t) => this.status(t) === "needs-attention");
    section.toggleClass("is-needs-attention", needsAttention && !active);
    // The worst state among its terminals, as a dot, so a folded group still
    // reads at a glance; the summary after it says it in words.
    const rolled = rollUpStatus(members.map((t) => this.status(t)));
    if (rolled) row.createSpan({ cls: `terminus-sidebar-status terminus-sidebar-group-status is-${rolled}`, attr: { "aria-label": STATUS_LABELS[rolled] } });
    // Back from a snooze and not yet visited.
    if (group.wokeAt !== null) {
      row.createSpan({ cls: "terminus-sidebar-woke", text: "Woke", attr: { title: `Back from a snooze at ${wakeLabel(group.wokeAt)}` } });
    }
    this.renderGroupSummary(row, group.id, members, active);

    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "plus", "New terminal in this group", () => void this.plugin.groups.newTerminal(group.id));
    iconButton(actions, "check-circle-2", "Settle: put this group away as done", () => {
      if (!this.plugin.groups.settleGroup(group.id)) new Notice("Terminus: a session in this group is working or waiting on you");
    });
    // The group's own menu, the same one its right-click opens.
    iconButton(actions, "more-horizontal", "More options", (evt) => this.showGroupMenu(evt, group, row));
    this.renderCloseButton(actions, group.id, members, "Close this group and its terminals", () => this.plugin.groups.closeGroup(group.id), row);

    row.addEventListener("click", () => void this.plugin.groups.selectGroup(group.id));
    row.addEventListener("contextmenu", (evt) => this.showGroupMenu(evt, group, row));

    // Folded: just the row (and a pending close question).
    if (group.collapsed) return;

    // Where the group works: its git branch and its own folder (the vault
    // root is every group's default, so it's left out). Its main note heads
    // its notes, in the body.
    const note = noteFile(this.plugin, group.note);
    const branch = this.groupBranch(group, members);
    const meta = branch || group.folder ? section.createDiv({ cls: "terminus-sidebar-group-meta" }) : null;
    if (meta && branch) {
      setTooltip(iconLabel(meta, "git-branch", branch, "terminus-sidebar-branch"), "Git branch");
    }
    if (meta && group.folder) {
      const folder = iconLabel(meta, "folder", this.folderLabel(group.folder), "terminus-sidebar-folder");
      setTooltip(folder, "New terminals in this group start here");
    }
    if (note) this.renderNoteSuggestion(section, group.id, note);

    // The card's body, below a rule: its terminals and the tools open in it
    // (tabs that aren't vault files), then its notes -- what every Claude
    // session in it is told the work is about.
    const tools = this.plugin.groups.tabsIn(group.id).filter((leaf) => !this.tabFile(leaf));
    const body = section.createDiv({ cls: "terminus-sidebar-group-terminals" });
    for (const view of members) this.renderTerminal(body, view);
    for (const leaf of tools) this.renderTab(body, leaf, group);
    this.renderNotes(body, group);
    this.renderOpened(body, group);
    this.renderIgnored(body, group);
  }

  /**
   * Vault files the group's Claude sessions read or edited that aren't its
   * notes: muted, under the notes, the most recent few unless expanded.
   * Never added on their own; "+" makes one a note, × hides it until the
   * session starts over. Opening one doesn't put it in the group.
   */
  private renderOpened(body: HTMLElement, group: TerminalGroup): void {
    const opened = this.plugin.groups.claudeOpened(group.id);
    if (opened.length === 0) return;
    const section = body.createDiv({ cls: "terminus-sidebar-notes terminus-sidebar-opened" });
    // Folded to its heading unless opened: the explorer's rings show the
    // files anyway, and the group's own files matter more.
    const open = this.foldHeading(section, `${group.id}:opened`, "Claude also opened", opened.length, true);
    setTooltip(section.firstElementChild as HTMLElement, "Files Claude read or edited that aren't in this Terminus group. Add one to tell every session in the group about it.");
    if (!open) return;
    const expanded = this.openedExpanded.has(group.id);
    const shown = expanded ? opened : opened.slice(0, OPENED_SHOWN);
    for (const file of shown) this.renderOpenedRow(section, group, file);
    if (opened.length > OPENED_SHOWN) {
      const more = section.createDiv({ cls: "terminus-sidebar-opened-more", text: expanded ? "Show fewer" : `Show all ${opened.length}` });
      const toggle = () => {
        if (expanded) this.openedExpanded.delete(group.id);
        else this.openedExpanded.add(group.id);
        this.render();
      };
      makeActivatable(more, toggle, () => undefined);
      more.addEventListener("click", toggle);
    }
  }

  /**
   * A section heading that folds: a chevron, the label and, folded, how
   * many rows it holds. Returns whether the section is open. A section that
   * can't fold right now (it needs the user) is open with no chevron.
   */
  private foldHeading(section: HTMLElement, key: string, label: string, count: number, foldable: boolean): boolean {
    const open = !foldable || this.sectionsOpen.has(key);
    const heading = section.createDiv({ cls: "terminus-sidebar-notes-heading" });
    if (foldable) {
      heading.addClass("is-foldable");
      setIcon(heading.createSpan({ cls: "terminus-sidebar-fold-icon" }), open ? "chevron-down" : "chevron-right");
    }
    heading.createSpan({ text: label });
    if (!open) heading.createSpan({ cls: "terminus-sidebar-notes-count", text: String(count) });
    if (foldable) {
      const toggle = () => {
        if (open) this.sectionsOpen.delete(key);
        else this.sectionsOpen.add(key);
        this.render();
      };
      makeActivatable(heading, toggle, () => undefined);
      heading.addEventListener("click", toggle);
    }
    return open;
  }

  /** A folder among the group's files: it stands for everything in it, so
   *  it has no tab of its own; clicking it shows it in the file explorer. */
  private renderFolderEntry(section: HTMLElement, group: TerminalGroup, entry: string, state: "adding" | "removing" | null): void {
    const row = section.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab terminus-sidebar-note-row is-folder" });
    if (state) row.addClass(`is-${state}`);
    setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), "folder");
    row.createSpan({ cls: "terminus-sidebar-terminal-name", text: entryName(entry) });
    if (state === "adding") hint(row.createSpan({ cls: "terminus-sidebar-note-tag is-adding", text: "adding" }), "Claude hears about it with your next message");
    else if (state === "removing") hint(row.createSpan({ cls: "terminus-sidebar-note-tag is-removing", text: "removing" }), "Claude is told it's gone with your next message");
    setTooltip(row, `${entry}\nA folder: Claude is told everything in it is part of the work`);
    if (state === "removing") return;
    const remove = () => this.plugin.groups.removeNoteFromGroup(group.id, entry);
    const ignore = () => this.plugin.groupStore.ignore(group.id, [entry]);
    const menu = (evt: MouseEvent) => {
      evt.preventDefault();
      const m = new TerminusMenu();
      m.addItem((item) => item.setTitle("Remove from Terminus group").setIcon("x").onClick(remove));
      m.addItem((item) => item.setTitle("Tell Claude to ignore it").setIcon("ban").onClick(ignore));
      m.showAtMouseEvent(evt);
    };
    const reveal = () => this.revealInExplorer(entry);
    makeActivatable(row, reveal, menu);
    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "x", "Remove from Terminus group", remove);
    row.addEventListener("click", reveal);
    row.addEventListener("contextmenu", menu);
  }

  /** Shows a folder entry's folder in the file explorer. */
  private revealInExplorer(entry: string): void {
    const folder = this.app.vault.getAbstractFileByPath(entryPath(entry));
    const explorer = this.app.workspace.getLeavesOfType("file-explorer")[0];
    if (!folder || !explorer) return;
    void this.app.workspace.revealLeaf(explorer);
    (explorer.view as { revealInFolder?: (file: unknown) => void }).revealInFolder?.(folder);
  }

  /**
   * Files the user asked the group's Claude sessions to ignore: at the foot
   * of the card, each marked "ignoring" until every running session has
   * been told. One let back in stays, struck through, until they have.
   */
  private renderIgnored(body: HTMLElement, group: TerminalGroup): void {
    const pending = this.plugin.groups.pendingIgnored(group.id);
    if (group.ignored.length === 0 && pending.removing.length === 0) return;
    const section = body.createDiv({ cls: "terminus-sidebar-notes terminus-sidebar-ignored" });
    const activity = this.plugin.groups.ignoredActivity(group.id);
    // Folded once settled; open while a change is on its way to Claude or a
    // session already has an ignored file in its conversation.
    const needsYou = pending.adding.length > 0 || pending.removing.length > 0 || [...activity.values()].some((a) => a.alreadyRead);
    const open = this.foldHeading(section, `${group.id}:ignored`, "Ignored", group.ignored.length, !needsYou);
    if (open && this.plugin.settings.multiAgent.tellClaudeGroupNotes) {
      section.firstElementChild?.createSpan({ cls: "terminus-sidebar-notes-gloss", text: "· kept out of Claude's context" });
    }
    if (!open) return;
    for (const path of group.ignored) {
      this.renderIgnoredRow(section, group, path, pending.adding.includes(path), activity.get(path) ?? { alreadyRead: false, refused: 0 });
    }
    for (const path of pending.removing) {
      const row = section.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab terminus-sidebar-ignored-row is-removing" });
      setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), "ban");
      row.createSpan({ cls: "terminus-sidebar-terminal-name", text: entryName(path) });
      hint(row.createSpan({ cls: "terminus-sidebar-note-tag is-adding", text: "letting back in" }), "Claude is told it may use it again with your next message");
      setTooltip(row, path);
    }
  }

  private renderIgnoredRow(
    section: HTMLElement,
    group: TerminalGroup,
    entry: string,
    telling: boolean,
    activity: { alreadyRead: boolean; refused: number }
  ): void {
    const folder = isFolderEntry(entry);
    const target = this.app.vault.getAbstractFileByPath(entryPath(entry));
    const row = section.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab terminus-sidebar-ignored-row" });
    setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), folder ? "folder-x" : "ban");
    row.createSpan({ cls: "terminus-sidebar-terminal-name", text: entryName(entry) });
    // The refused count is a quiet number; at most one tag, the one that
    // asks something of the user first.
    if (activity.refused > 0) {
      const count = row.createSpan({ cls: "terminus-sidebar-refused" });
      setIcon(count.createSpan({ cls: "terminus-sidebar-refused-icon" }), "shield-x");
      count.createSpan({ text: String(activity.refused) });
      hint(count, `Terminus refused ${activity.refused === 1 ? "a read" : `${activity.refused} reads`} of ${folder ? "files in it" : "it"} this session`);
    }
    if (activity.alreadyRead) {
      hint(
        row.createSpan({ cls: "terminus-sidebar-note-tag is-edited", text: "already read" }),
        `A session in this group read ${folder ? "something in it" : "it"} before you ignored it, so it's still in that conversation. Type /clear in that terminal to drop it.${telling ? " The others are told to ignore it with your next message." : ""}`
      );
    } else if (telling) {
      hint(row.createSpan({ cls: "terminus-sidebar-note-tag is-removing", text: "ignoring" }), "Claude is told to ignore it with your next message");
    }
    setTooltip(row, folder ? `${entry}\nA folder: everything in it is ignored` : entry);
    const stop = () => this.plugin.groupStore.unignore(group.id, entry);
    const add = () => this.plugin.groupStore.addNotes(group.id, [entry]);
    const open = () => {
      if (folder) this.revealInExplorer(entry);
      else if (target instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(target);
    };
    const menu = (evt: MouseEvent) => {
      evt.preventDefault();
      const m = new TerminusMenu();
      m.addItem((item) => item.setTitle("Stop ignoring").setIcon("undo-2").onClick(stop));
      m.addItem((item) => item.setTitle(`Add to Terminus group “${group.name}”`).setIcon("plus").onClick(add));
      m.showAtMouseEvent(evt);
    };
    makeActivatable(row, open, menu);
    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "undo-2", "Stop ignoring", stop);
    row.addEventListener("click", open);
    row.addEventListener("contextmenu", menu);
  }

  private renderOpenedRow(section: HTMLElement, group: TerminalGroup, opened: OpenedFile): void {
    const file = this.app.vault.getAbstractFileByPath(opened.path);
    if (!(file instanceof TFile)) return;
    const row = section.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab terminus-sidebar-opened-row" });
    setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), "file");
    row.createSpan({ cls: "terminus-sidebar-terminal-name", text: file.basename });
    hint(
      row.createSpan({ cls: `terminus-sidebar-note-tag is-${opened.kind}`, text: opened.kind }),
      opened.kind === "edited" ? "Claude changed it" : "Claude read it"
    );
    setTooltip(row, file.path);
    const add = () => this.plugin.groupStore.addNotes(group.id, [file.path]);
    const hide = () => this.plugin.groups.hideOpened(group.id, file.path);
    const ignore = () => this.plugin.groupStore.ignore(group.id, [file.path]);
    const open = () => {
      // Its own tab if one is open; otherwise a new one in no group, since
      // a group's tab would make it one of the group's notes.
      let existing: WorkspaceLeaf | null = null;
      this.app.workspace.iterateRootLeaves((leaf) => {
        if (!existing && this.tabFile(leaf)?.path === file.path) existing = leaf;
      });
      if (existing) void this.plugin.groups.showTab(existing);
      else void this.app.workspace.getLeaf("tab").openFile(file);
    };
    const menu = (evt: MouseEvent) => {
      evt.preventDefault();
      const m = new TerminusMenu();
      m.addItem((item) => item.setTitle(`Add to Terminus group “${group.name}”`).setIcon("plus").onClick(add));
      m.addItem((item) => item.setTitle("Tell Claude to ignore it").setIcon("ban").onClick(ignore));
      m.addItem((item) => item.setTitle("Hide").setIcon("eye-off").onClick(hide));
      m.showAtMouseEvent(evt);
    };
    makeActivatable(row, open, menu);
    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "plus", `Add to Terminus group “${group.name}”`, add);
    iconButton(actions, "ban", "Tell Claude to ignore it", ignore);
    iconButton(actions, "x", "Hide until the session starts over", hide);
    row.addEventListener("click", open);
    row.addEventListener("contextmenu", menu);
  }

  /**
   * A group's notes: the main note first, then the rest, each marked "not
   * open" when its tab is closed (it's still in the group), and "adding" or
   * "removing" while a running session hasn't been told yet. Removed notes a
   * session still knows stay, struck through, until it's told.
   */
  private renderNotes(body: HTMLElement, group: TerminalGroup): void {
    const pending = this.plugin.groups.pendingNotes(group.id);
    const section = body.createDiv({ cls: "terminus-sidebar-notes" });
    const heading = section.createDiv({ cls: "terminus-sidebar-notes-heading" });
    heading.createSpan({ text: "Files" });
    if (group.notes.length > 0 && this.plugin.settings.multiAgent.tellClaudeGroupNotes) {
      heading.createSpan({ cls: "terminus-sidebar-notes-gloss", text: "· in Claude's context" });
    }
    if (group.notes.length === 0 && pending.removing.length === 0) {
      section.createDiv({ cls: "terminus-sidebar-notes-empty", text: "No files yet. Drag files or folders here, or right-click them in the file explorer." });
    }
    // The first few, unless expanded; the main note and anything on its way
    // to Claude show regardless, so nothing that needs a look is hidden.
    const expanded = this.filesExpanded.has(group.id);
    const shown = expanded || group.notes.length <= FILES_SHOWN + 1
      ? group.notes
      : group.notes.filter((path, i) => i < FILES_SHOWN || path === group.note || pending.adding.includes(path));
    for (const path of shown) this.renderNote(section, group, path, pending.adding.includes(path) ? "adding" : null);
    if (shown.length < group.notes.length || expanded) {
      const more = section.createDiv({
        cls: "terminus-sidebar-opened-more",
        text: expanded ? "Show fewer" : `Show all ${group.notes.length}`,
      });
      const toggle = () => {
        if (expanded) this.filesExpanded.delete(group.id);
        else this.filesExpanded.add(group.id);
        this.render();
      };
      makeActivatable(more, toggle, () => undefined);
      more.addEventListener("click", toggle);
    }
    for (const path of pending.removing) this.renderNote(section, group, path, "removing");
    const ignoredPending = this.plugin.groups.pendingIgnored(group.id);
    const changes = pending.adding.length + pending.removing.length + ignoredPending.adding.length + ignoredPending.removing.length;
    if (changes > 0) {
      const line = section.createDiv({ cls: "terminus-sidebar-notes-pending" });
      setIcon(line.createSpan({ cls: "terminus-meta-icon" }), "clock");
      // The rows' tags say which; this says when.
      line.createSpan({ text: "Goes to Claude with your next message" });
    }
  }

  private renderNote(section: HTMLElement, group: TerminalGroup, path: string, state: "adding" | "removing" | null): void {
    if (isFolderEntry(path)) {
      this.renderFolderEntry(section, group, path, state);
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    const tab = state === "removing" ? null : this.plugin.groups.noteTab(group.id, path);
    const isMain = group.note === path;
    const row = section.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab terminus-sidebar-note-row" });
    const leafId = tab ? (tab as WorkspaceLeaf & { id?: string }).id : undefined;
    if (leafId) row.dataset.leaf = leafId;
    row.toggleClass("is-main", isMain);
    row.toggleClass("is-closed", !tab && state !== "removing");
    if (state) row.addClass(`is-${state}`);

    setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), isMain ? "star" : "file-text");
    row.createSpan({ cls: "terminus-sidebar-terminal-name", text: file instanceof TFile ? file.basename : pathBasename(path) });
    if (state === "adding") hint(row.createSpan({ cls: "terminus-sidebar-note-tag is-adding", text: "adding" }), "Claude hears about it with your next message");
    else if (state === "removing") hint(row.createSpan({ cls: "terminus-sidebar-note-tag is-removing", text: "removing" }), "Claude is told it's gone with your next message");
    else if (!tab) hint(row.createSpan({ cls: "terminus-sidebar-note-tag", text: "not open" }), "Its tab is closed. It's still in the group, so Claude still knows it.");
    setTooltip(row, isMain ? `Main note: names the group\n${path}` : path);

    if (state === "removing") return;
    const remove = () => this.plugin.groups.removeNoteFromGroup(group.id, path);
    const open = () => void (tab ? this.plugin.groups.showTab(tab) : this.plugin.groups.openNoteInGroup(group.id, path));
    const menu = (evt: MouseEvent) => {
      evt.preventDefault();
      const m = new TerminusMenu();
      if (file instanceof TFile && file.extension === "md" && !isMain) {
        m.addItem((item) =>
          item
            .setTitle("Make this the main note")
            .setIcon("star")
            .onClick(() => void linkNote(this.plugin, group.id, file))
        );
      }
      m.addItem((item) => item.setTitle("Remove from Terminus group").setIcon("x").onClick(remove));
      m.addItem((item) =>
        item
          .setTitle("Tell Claude to ignore it")
          .setIcon("ban")
          .onClick(() => this.plugin.groupStore.ignore(group.id, [path]))
      );
      if (tab) m.addItem((item) => item.setTitle("Close tab (the file stays in the group)").setIcon("panel-top-close").onClick(() => tab.detach()));
      m.showAtMouseEvent(evt);
    };
    makeActivatable(row, open, menu);
    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "x", "Remove from Terminus group", remove);
    row.addEventListener("click", open);
    row.addEventListener("contextmenu", menu);
  }

  /**
   * A shelf of groups kept out of the main list, one line each under a
   * heading that folds: Snoozed (back at a time) and Done (put away with
   * Settle). Their terminals keep running.
   */
  private renderShelf(
    list: HTMLElement,
    terminals: TerminalView[],
    shelf: {
      label: string;
      groups: TerminalGroup[];
      open: boolean;
      toggle: () => void;
      detail: (group: TerminalGroup, terminals: number) => string;
      restoreLabel: string;
      restore: (group: TerminalGroup) => void;
    }
  ): void {
    const section = list.createDiv({ cls: "terminus-sidebar-done" });
    const heading = section.createDiv({ cls: "terminus-sidebar-done-heading" });
    setIcon(heading.createSpan({ cls: "terminus-sidebar-chevron" }), shelf.open ? "chevron-down" : "chevron-right");
    heading.createSpan({ text: shelf.label });
    heading.createSpan({ cls: "terminus-sidebar-done-count", text: String(shelf.groups.length) });
    const toggle = () => {
      shelf.toggle();
      this.render();
    };
    heading.addEventListener("click", toggle);
    makeActivatable(heading, toggle, () => undefined);
    heading.setAttr("aria-expanded", String(shelf.open));
    if (!shelf.open) return;
    for (const group of shelf.groups) {
      const members = terminals.filter((t) => t.groupId === group.id).length;
      const active = this.plugin.groupStore.activeGroupId === group.id;
      const row = section.createDiv({ cls: "terminus-sidebar-done-row" });
      row.toggleClass("is-active", active);
      row.style.setProperty("--terminus-group-color", group.color);
      groupIcon(row);
      row.createSpan({ cls: "terminus-sidebar-done-name", text: group.name, attr: { title: group.name } });
      row.createSpan({ cls: "terminus-sidebar-group-state", text: active ? "Showing" : shelf.detail(group, members) });
      const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
      iconButton(actions, "undo-2", shelf.restoreLabel, () => shelf.restore(group));
      const open = () => void this.plugin.groups.selectGroup(group.id);
      makeActivatable(row, open, (evt) => this.showGroupMenu(evt, group, row));
      row.addEventListener("click", open);
      row.addEventListener("contextmenu", (evt) => this.showGroupMenu(evt, group, row));
    }
  }

  /** The chevron that folds a group.
   *  It's its own control, so a click on it folds without also selecting
   *  the group; from the keyboard, ← folds and → unfolds the focused row. */
  private renderFoldChevron(row: HTMLElement, groupId: string, collapsed: boolean): void {
    const fold = (next: boolean) => this.plugin.groupStore.setCollapsed(groupId, next);
    // The same Lucide chevrons as the Agent inbox's cards and sections.
    const chevron = row.createEl("button", {
      cls: "terminus-sidebar-chevron",
      // The group row is itself focusable (← and → fold it), so its chevron
      // stays out of the tab order.
      attr: { "aria-label": collapsed ? "Expand" : "Collapse", "aria-expanded": String(!collapsed), tabindex: "-1" },
    });
    setIcon(chevron, collapsed ? "chevron-right" : "chevron-down");
    chevron.addEventListener("click", (evt) => {
      evt.stopPropagation();
      fold(!collapsed);
    });
    row.addEventListener("keydown", (evt) => {
      if (evt.target !== row) return;
      if (evt.key === "ArrowLeft" && !collapsed) fold(true);
      else if (evt.key === "ArrowRight" && collapsed) fold(false);
    });
  }

  /** "Turn finished. Move the note to review?" -- a suggestion only; the
   *  note changes only if the user says so. */
  private renderNoteSuggestion(section: HTMLElement, groupId: string, note: TFile): void {
    const suggestion = this.plugin.groups.noteSuggestions.get(groupId);
    if (!suggestion) return;
    // Stale once the note's status has moved on by other means.
    const current = noteStatus(this.plugin, note);
    if ((suggestion === "review" && current !== "active") || (suggestion === "active" && current !== "review")) {
      this.plugin.groups.noteSuggestions.delete(groupId);
      return;
    }
    const row = section.createDiv({ cls: "terminus-sidebar-suggestion" });
    row.createSpan({
      text: suggestion === "review" ? "Turn finished. Move the note to review?" : "Working again. Move the note back to active?",
    });
    row.createEl("button", { text: suggestion === "review" ? "Move to review" : "Move to active", cls: "mod-cta" }).addEventListener("click", () => {
      this.plugin.groups.noteSuggestions.delete(groupId);
      void setNoteStatus(this.plugin, note, suggestion);
    });
    row.createEl("button", { text: "Not now" }).addEventListener("click", () => {
      this.plugin.groups.noteSuggestions.delete(groupId);
      this.render();
    });
  }

  private renderRenameInput(row: HTMLElement, group: TerminalGroup): void {
    const input = row.createEl("input", { cls: "terminus-sidebar-rename", attr: { type: "text", value: group.name } });
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      this.renamingGroupId = null;
      if (save) this.plugin.groupStore.rename(group.id, input.value);
      this.render();
    };
    input.addEventListener("click", (evt) => evt.stopPropagation());
    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") finish(true);
      else if (evt.key === "Escape") finish(false);
    });
    // A re-render removes this field, which blurs it: that's not the user
    // leaving it, and the next render brings a fresh one back.
    input.addEventListener("blur", () => {
      if (!this.rendering && input.isConnected) finish(true);
    });
    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  private renderUngrouped(list: HTMLElement, members: TerminalView[]): void {
    const section = list.createDiv({ cls: "terminus-sidebar-group is-ungrouped" });
    const row = section.createDiv({ cls: "terminus-sidebar-group-row is-ungrouped" });
    row.createSpan({ cls: "terminus-sidebar-group-name", text: "Ungrouped" });
    row.createSpan({ cls: "terminus-sidebar-group-state", text: "Shown in every group" });
    this.makeDropTarget(row, null);
    if (members.length === 0) {
      section.createDiv({ cls: "terminus-sidebar-empty", text: "Drag a terminal here to show it in every group." });
      return;
    }
    for (const view of members) this.renderTerminal(section, view);
  }

  private renderTerminal(section: HTMLElement, view: TerminalView): void {
    const token = view.hookToken;
    const row = section.createDiv({ cls: "terminus-sidebar-terminal" });
    row.toggleClass("is-selected", this.selected.has(token));
    row.dataset.token = token;
    row.toggleClass("is-focused", token === this.focusedToken);
    const color = view.effectiveColor;
    if (color) row.style.setProperty("--terminus-terminal-color", color);
    row.draggable = true;
    makeActivatable(row, () => void this.plugin.focusTerminal(token), (evt) => this.showTerminalMenu(evt, this.dragSet(view)));

    row.createSpan({ cls: "terminus-sidebar-terminal-color" });
    row.createSpan({ cls: "terminus-sidebar-terminal-name", text: view.getDisplayText() });
    const preview = this.preview(token);
    if (preview) setTooltip(row, preview, { delay: 400 });
    const pending = this.plugin.pendingChangesStore.list().filter((c) => c.contributors[0]?.token === token).length;
    if (pending > 0) {
      const badge = row.createSpan({ cls: "terminus-sidebar-pending", text: String(pending), attr: { "aria-label": `${pending} ${pending === 1 ? "change" : "changes"} to review` } });
      setTooltip(badge, "Review in the Agent inbox");
      badge.addEventListener("click", (evt) => {
        evt.stopPropagation();
        void this.plugin.revealInboxCard(token);
      });
    }
    const status = this.status(view);
    if (status) {
      row.createSpan({ cls: `terminus-sidebar-status is-${status}`, attr: { "aria-label": STATUS_LABELS[status] } });
    } else {
      row.createSpan({ cls: "terminus-sidebar-shell-tag", text: "Shell", attr: { title: "Claude isn't running here" } });
    }

    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "more-horizontal", "More options", (evt) => this.showTerminalMenu(evt, this.dragSet(view)));
    this.renderCloseButton(actions, token, [view], "Close terminal", () => this.plugin.groups.closeTerminals([view]), null);

    row.addEventListener("click", (evt) => {
      if (evt.metaKey || evt.ctrlKey || evt.shiftKey) {
        if (this.selected.has(token)) this.selected.delete(token);
        else this.selected.add(token);
        this.render();
        return;
      }
      void this.plugin.focusTerminal(token);
    });
    row.addEventListener("contextmenu", (evt) => this.showTerminalMenu(evt, this.dragSet(view)));
    row.addEventListener("dragstart", (evt) => {
      const tokens = this.dragSet(view).map((t) => t.hookToken);
      evt.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(tokens));
      if (evt.dataTransfer) evt.dataTransfer.effectAllowed = "move";
    });

    if (this.confirmingClose === token) this.renderCloseConfirm(section, token, () => this.plugin.groups.closeTerminals([view]));
  }

  /** × closes at once, unless a session in it is mid-turn or waiting on an
   *  answer: then it asks inline first. Pending changes never block it. */
  /** `groupRow`: a group's confirmation goes right under its row, before
   *  its terminals; a terminal's (null) is added after the row by
   *  renderTerminal. */
  private renderCloseButton(
    actions: HTMLElement,
    key: string,
    terminals: TerminalView[],
    label: string,
    close: () => void,
    groupRow: HTMLElement | null
  ): void {
    iconButton(actions, "x", label, () => {
      if (this.plugin.groups.busy(terminals).length > 0) {
        this.confirmingClose = key;
        this.render();
        return;
      }
      close();
    });
    if (groupRow && this.confirmingClose === key) this.renderCloseConfirm(groupRow.parentElement ?? groupRow, key, close, groupRow);
  }

  private renderCloseConfirm(parent: HTMLElement, key: string, close: () => void, after?: HTMLElement): void {
    if (parent.querySelector(`[data-confirm="${CSS.escape(key)}"]`)) return;
    const confirm = createDiv({ cls: "terminus-sidebar-confirm", attr: { "data-confirm": key } });
    if (after) after.after(confirm);
    else parent.appendChild(confirm);
    setIcon(confirm.createSpan({ cls: "terminus-meta-icon" }), "alert-triangle");
    confirm.createSpan({ cls: "terminus-sidebar-confirm-text", text: "Claude is mid-turn here. Close anyway?" });
    confirm.createEl("button", { text: "Close", cls: "mod-warning" }).addEventListener("click", () => {
      this.confirmingClose = null;
      close();
    });
    confirm.createEl("button", { text: "Cancel" }).addEventListener("click", () => {
      this.confirmingClose = null;
      this.render();
    });
  }

  /**
   * Dragging a group by its row reorders the groups: the card under the
   * pointer shows a line above or below it for where the group will go. Not
   * while its name is being typed, where a drag would select text instead.
   * (Menu items "Move up" / "Move down" do the same from the keyboard.)
   */
  private makeReorderable(section: HTMLElement, row: HTMLElement, groupId: string): void {
    row.draggable = this.renamingGroupId !== groupId;
    row.addEventListener("dragstart", (evt) => {
      if (!evt.dataTransfer) return;
      evt.dataTransfer.setData(GROUP_DRAG_TYPE, groupId);
      evt.dataTransfer.effectAllowed = "move";
      section.addClass("is-dragging");
    });
    row.addEventListener("dragend", () => {
      section.removeClass("is-dragging");
      this.contentEl.querySelectorAll(".is-drop-before, .is-drop-after").forEach((el) => el.removeClasses(["is-drop-before", "is-drop-after"]));
    });
    const where = (evt: DragEvent): "before" | "after" => {
      const rect = section.getBoundingClientRect();
      return evt.clientY < rect.top + rect.height / 2 ? "before" : "after";
    };
    section.addEventListener("dragover", (evt) => {
      if (!evt.dataTransfer?.types.includes(GROUP_DRAG_TYPE)) return;
      evt.preventDefault();
      const side = where(evt);
      section.toggleClass("is-drop-before", side === "before");
      section.toggleClass("is-drop-after", side === "after");
    });
    section.addEventListener("dragleave", (evt) => {
      if (evt.relatedTarget instanceof Node && section.contains(evt.relatedTarget)) return;
      section.removeClasses(["is-drop-before", "is-drop-after"]);
    });
    section.addEventListener("drop", (evt) => {
      const movedId = evt.dataTransfer?.getData(GROUP_DRAG_TYPE);
      section.removeClasses(["is-drop-before", "is-drop-after"]);
      if (!movedId) return;
      evt.preventDefault();
      this.plugin.groupStore.moveGroup(movedId, groupId, where(evt));
    });
  }

  /** The terminals a drag or ⋯ acts on: the whole selection when the row is
   *  part of it, otherwise just the row. */
  private dragSet(view: TerminalView): TerminalView[] {
    if (!this.selected.has(view.hookToken)) return [view];
    return this.plugin.groups.terminals().filter((t) => this.selected.has(t.hookToken));
  }

  private makeDropTarget(row: HTMLElement, target: GroupTarget): void {
    row.addEventListener("dragover", (evt) => {
      if (!evt.dataTransfer?.types.includes(DRAG_TYPE)) return;
      evt.preventDefault();
      row.addClass("is-drop-target");
    });
    row.addEventListener("dragleave", () => row.removeClass("is-drop-target"));
    row.addEventListener("drop", (evt) => {
      row.removeClass("is-drop-target");
      const raw = evt.dataTransfer?.getData(DRAG_TYPE);
      if (!raw) return;
      evt.preventDefault();
      const tokens = new Set(JSON.parse(raw) as string[]);
      const views = this.plugin.groups.terminals().filter((t) => tokens.has(t.hookToken));
      this.selected.clear();
      this.plugin.groups.moveTerminals(views, target);
    });
  }

  /** The whole card takes notes dragged from the file explorer or a tab
   *  header: they join the group's notes (a tab isn't opened for them).
   *  Terminals dragged onto the row are the row's own drop target. */
  private makeNoteDropTarget(card: HTMLElement, groupId: string): void {
    card.addEventListener("dragover", (evt) => {
      if (evt.dataTransfer?.types.includes(DRAG_TYPE) || !isVaultFileDrag(this.app)) return;
      evt.preventDefault();
      card.addClass("is-note-drop-target");
    });
    // Leaving a child for another fires dragleave too: only clear once the
    // pointer is really outside the card.
    card.addEventListener("dragleave", (evt) => {
      const r = card.getBoundingClientRect();
      if (evt.clientX <= r.left || evt.clientX >= r.right || evt.clientY <= r.top || evt.clientY >= r.bottom) card.removeClass("is-note-drop-target");
    });
    card.addEventListener("drop", (evt) => {
      card.removeClass("is-note-drop-target");
      if (evt.dataTransfer?.types.includes(DRAG_TYPE)) return;
      const entries = draggedVaultItems(this.app, evt)
        .map(itemEntry)
        .filter((entry): entry is string => entry !== null);
      if (entries.length === 0) return;
      evt.preventDefault();
      this.plugin.groupStore.addNotes(groupId, entries);
    });
  }

  /**
   * Tabs showing a vault file that are in no group, folded under a heading
   * like the Snoozed and Done shelves: they show in every group and Claude
   * isn't told about them. Each can join the selected group.
   */
  private renderOutsideTabs(list: HTMLElement): void {
    const tabs = this.plugin.groups.outsideTabs();
    if (tabs.length === 0) return;
    const active = this.plugin.groupStore.get(this.plugin.groupStore.activeGroupId);
    const section = list.createDiv({ cls: "terminus-sidebar-done terminus-sidebar-outside" });
    const heading = section.createDiv({ cls: "terminus-sidebar-done-heading" });
    setIcon(heading.createSpan({ cls: "terminus-sidebar-chevron" }), this.outsideOpen ? "chevron-down" : "chevron-right");
    heading.createSpan({ text: "Open outside groups" });
    heading.createSpan({ cls: "terminus-sidebar-done-count", text: String(tabs.length) });
    setTooltip(heading, "Tabs in no Terminus group show in every group. Claude isn't told about them.");
    const toggle = () => {
      this.outsideOpen = !this.outsideOpen;
      this.render();
    };
    heading.addEventListener("click", toggle);
    makeActivatable(heading, toggle, () => undefined);
    heading.setAttr("aria-expanded", String(this.outsideOpen));
    if (!this.outsideOpen) return;
    for (const { leaf, file } of tabs) {
      const row = section.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab terminus-sidebar-outside-row" });
      const leafId = (leaf as WorkspaceLeaf & { id?: string }).id;
      if (leafId) row.dataset.leaf = leafId;
      setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), "file-text");
      row.createSpan({ cls: "terminus-sidebar-terminal-name", text: file.basename });
      setTooltip(row, file.path);
      const open = () => void this.plugin.groups.showTab(leaf);
      makeActivatable(row, open, () => undefined);
      row.addEventListener("click", open);
      if (!active) continue;
      const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
      iconButton(actions, "plus", `Add to Terminus group “${active.name}”`, () => this.plugin.groups.addTabToGroup(leaf, active.id, true));
    }
  }

  /** A note (or other tab) open in a group: click to bring it forward;
   *  right-click to make it the group's note or move it; × closes it. */
  private renderTab(body: HTMLElement, leaf: WorkspaceLeaf, group: TerminalGroup): void {
    const row = body.createDiv({ cls: "terminus-sidebar-terminal terminus-sidebar-tab" });
    const leafId = (leaf as WorkspaceLeaf & { id?: string }).id;
    if (leafId) row.dataset.leaf = leafId;
    const open = () => void this.plugin.groups.showTab(leaf);
    const file = this.tabFile(leaf);
    const menu = (evt: MouseEvent) => {
      evt.preventDefault();
      const m = new TerminusMenu();
      if (file?.extension === "md") {
        m.addItem((item) =>
          item
            .setTitle("Make this the main note")
            .setIcon("file-text")
            .onClick(() => void linkNote(this.plugin, group.id, file))
        );
        m.addSeparator();
      }
      addMoveItems(m, this.plugin, { tab: leaf });
      m.addItem((item) => item.setTitle("Close tab").setIcon("x").onClick(() => leaf.detach()));
      m.showAtMouseEvent(evt);
    };
    makeActivatable(row, open, menu);
    setIcon(row.createSpan({ cls: "terminus-sidebar-tab-icon" }), leaf.view.getIcon() || "file");
    row.createSpan({ cls: "terminus-sidebar-terminal-name", text: leaf.getDisplayText() });
    if (file) setTooltip(row, file.path);
    const actions = row.createDiv({ cls: "terminus-sidebar-row-actions" });
    iconButton(actions, "x", "Close tab", () => leaf.detach());
    row.addEventListener("click", open);
    row.addEventListener("contextmenu", menu);
  }

  private tabFile(leaf: WorkspaceLeaf): TFile | null {
    const path = (leaf.getViewState().state as { file?: unknown } | undefined)?.file;
    const file = typeof path === "string" ? this.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile ? file : null;
  }

  /**
   * A terminal row's menu, from its ⋯, a right-click or the context-menu
   * key: Fork session and Send to a new terminal for a Claude terminal, then
   * the move items. For a ⌘-click selection the move items act on all of
   * it; fork and send continue one session, so they're left out.
   */
  private showTerminalMenu(evt: MouseEvent, views: TerminalView[]): void {
    const menu = new TerminusMenu();
    if (views.length === 1 && views[0]) {
      addForkItem(menu, this.plugin, views[0]);
      addDelegateItem(menu, this.plugin, views[0]);
      // Dropped by the menu when neither item applies (a shell).
      menu.addSeparator();
    }
    addMoveItems(menu, this.plugin, { terminals: views }, () => this.selected.clear());
    menu.showAtMouseEvent(evt);
  }

  /** `row`: the group's row, which Colour… opens its picker beside. Not
   *  the ⋯ that may have opened the menu: row buttons hide once the
   *  pointer leaves the row, so by then it has no position. */
  private showGroupMenu(evt: MouseEvent, group: TerminalGroup, row: HTMLElement): void {
    evt.preventDefault();
    showGroupMenu(evt, this.plugin, group, row, {
      rename: () => this.startRename(group.id),
      close: () => {
        const members = this.plugin.groups.terminalsIn(group.id);
        if (this.plugin.groups.busy(members).length > 0) {
          this.confirmingClose = group.id;
          this.render();
        } else {
          this.plugin.groups.closeGroup(group.id);
        }
      },
    });
  }

  /**
   * What's happening in a group, at the end of its row, so a group says
   * whether it needs you even folded: "Needs attention", "1 working",
   * "4 to review"; with none of those, "Showing" for the group on screen,
   * else when its last turn finished ("finished 5m ago").
   */
  private renderGroupSummary(row: HTMLElement, groupId: string, members: TerminalView[], active: boolean): void {
    const el = row.createSpan({ cls: "terminus-sidebar-group-state" });
    if (members.length === 0) {
      el.setText("No terminals");
      return;
    }
    const sessions = members.map((t) => this.plugin.agentSessionStore.get(t.hookToken)).filter((s) => s?.running);
    const tokens = new Set(members.map((t) => t.hookToken));
    const pending = this.plugin.pendingChangesStore.list().filter((c) => tokens.has(c.contributors[0]?.token ?? "")).length;
    const needs = sessions.some((s) => s?.status === "needs-attention");
    const working = sessions.filter((s) => s?.status === "working").length;
    const parts: HTMLElement[] = [];
    if (needs) parts.push(hint(el.createSpan({ cls: "is-needs-attention", text: "Needs attention" }), "A session here is waiting on you in its terminal"));
    if (working > 0) parts.push(hint(el.createSpan({ cls: "is-working", text: `${working} working` }), "Claude is mid-turn"));
    if (pending > 0) {
      const review = hint(el.createSpan({ cls: "is-review-link", text: `${pending} to review` }), "Open the Agent inbox for this group");
      review.addEventListener("click", (evt) => {
        evt.stopPropagation();
        void this.plugin.revealInboxGroup(groupId);
      });
      parts.push(review);
    }
    if (parts.length > 0) {
      // " · " between them, as separate nodes so each keeps its colour.
      parts.slice(1).forEach((part) => part.before(" · "));
      return;
    }
    if (active) {
      el.setText("Showing");
      el.addClass("is-showing");
      return;
    }
    const finishedAt = Math.max(0, ...sessions.map((s) => s?.lastTurnEndedAt ?? 0));
    if (finishedAt > 0) {
      el.addClass("terminus-sidebar-ago");
      el.dataset.at = String(finishedAt);
      el.setText(`finished ${timeAgo(finishedAt)}`);
      el.toggleClass("is-unread", sessions.some((s) => s?.status === "finished-unread"));
    }
  }

  /** "finished 5m ago" ages in place, once a minute, without a re-render
   *  (which would reset a rename being typed). */
  private refreshAges(): void {
    this.contentEl.querySelectorAll<HTMLElement>(".terminus-sidebar-ago").forEach((el) => {
      el.setText(`finished ${timeAgo(Number(el.dataset.at))}`);
    });
  }

  /** The group's git branch: its Claude sessions' (read at SessionStart
   *  and on Stop), else read for its folder (the vault's, by default) and
   *  kept for a minute. Several branches show as "main +1". */
  private groupBranch(group: TerminalGroup, members: TerminalView[]): string | null {
    if (!this.plugin.settings.multiAgent.showGitBranch) return null;
    const fromSessions = [
      ...new Set(members.map((t) => this.plugin.agentSessionStore.get(t.hookToken)?.branch).filter((b): b is string => !!b)),
    ];
    if (fromSessions.length > 0) return fromSessions.length === 1 ? fromSessions[0]! : `${fromSessions[0]} +${fromSessions.length - 1}`;
    const folder = group.folder ?? this.plugin.getVaultBasePath();
    const cached = this.branchByFolder.get(folder);
    if (!cached || Date.now() - cached.at > BRANCH_TTL_MS) {
      this.branchByFolder.set(folder, { branch: cached?.branch ?? null, at: Date.now() });
      void getGitBranch(folder).then((branch) => {
        this.branchByFolder.set(folder, { branch, at: Date.now() });
        if (branch !== (cached?.branch ?? null)) this.render();
      });
    }
    return cached?.branch ?? null;
  }

  /** What hovering a terminal tells you without opening it: what its
   *  session is doing or last said, and the files waiting for review. */
  private preview(token: string): string | null {
    const session = this.plugin.agentSessionStore.get(token);
    if (!session?.running) return null;
    const lines: string[] = [];
    const base = this.plugin.getVaultBasePath();
    if (session.status === "working") {
      lines.push(session.currentFile ? `Editing ${pathRelative(base, session.currentFile)}…` : "Working…");
    } else if (session.status === "needs-attention" && session.needsMessage) {
      lines.push(session.needsMessage);
    } else if (session.lastMessage) {
      const text = plainPreview(session.lastMessage);
      lines.push(text.length > 160 ? `${text.slice(0, 160)}…` : text);
    }
    const files = this.plugin.pendingChangesStore.list().filter((c) => c.contributors[0]?.token === token);
    if (files.length > 0) {
      lines.push("", `${files.length} to review:`);
      for (const change of files.slice(0, 5)) lines.push(`  ${pathRelative(base, change.diff.filePath)}`);
      if (files.length > 5) lines.push(`  and ${files.length - 5} more`);
    }
    return lines.length > 0 ? lines.join("\n") : null;
  }

  private status(view: TerminalView): SidebarStatus | null {
    const session = this.plugin.agentSessionStore.get(view.hookToken);
    if (!session?.running) return null;
    return session.status;
  }

  private folderLabel(folder: string | null): string {
    if (!folder) return pathBasename(this.plugin.getVaultBasePath());
    const relative = pathRelative(this.plugin.getVaultBasePath(), folder);
    return relative.startsWith("..") ? folder : relative || pathBasename(folder);
  }
}

type SidebarStatus = "working" | "needs-attention" | "finished-unread" | "idle";

const BRANCH_TTL_MS = 60_000;

/** Most urgent first. Idle says nothing at group level, so it's left out. */
const STATUS_PRIORITY: SidebarStatus[] = ["needs-attention", "working", "finished-unread"];

/** The one status that stands for several terminals: the most urgent
 *  among them, or null when none is worth a dot. */
function rollUpStatus(statuses: Array<SidebarStatus | null>): SidebarStatus | null {
  return STATUS_PRIORITY.find((status) => statuses.includes(status)) ?? null;
}

function hint(el: HTMLElement, tooltip: string): HTMLElement {
  setTooltip(el, tooltip);
  return el;
}

/** "just now", "5m ago", "2h ago", "3d ago". */
function timeAgo(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const STATUS_LABELS: Record<SidebarStatus, string> = {
  working: "Working",
  "needs-attention": "Needs attention",
  "finished-unread": "Finished",
  idle: "Idle",
};
