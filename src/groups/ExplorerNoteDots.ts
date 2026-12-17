import { isOpenGroup } from "../state/GroupStore";
import type TerminusPlugin from "../main";

const NOTE_CLASS = "terminus-group-note";
const OPENED_CLASS = "terminus-claude-opened";
/** Room each further dot takes, left of the first (see custom.css). */
const DOT_STEP_PX = 9;

/**
 * A dot in a Terminus group's colour after each file in the file explorer
 * that's one of the group's notes, one per open group it's in (Multi-agent
 * only). The dot itself is CSS (`.terminus-group-note::after`); this sets
 * the class and the colours on the explorer's rows.
 *
 * A hollow ring (`.terminus-claude-opened::before`) marks a file a Claude
 * session in the selected group read or edited that isn't one of that
 * group's notes: "Claude opened this; it isn't in your group". Only the
 * selected group's, so it answers the question for the work in view.
 *
 * The explorer adds rows as folders open and files appear, so each
 * explorer's tree is watched for added rows and redecorated on the next
 * frame. Event-driven only: group changes, layout changes, added rows.
 */
export class ExplorerNoteDots {
  private readonly observers = new Map<HTMLElement, MutationObserver>();
  private frame: number | null = null;

  constructor(private readonly plugin: TerminusPlugin) {}

  register(): void {
    const { workspace } = this.plugin.app;
    this.plugin.groupStore.on("change", this.schedule);
    this.plugin.registerEvent(
      workspace.on("layout-change", () => {
        this.watchExplorers();
        this.schedule();
      })
    );
    workspace.onLayoutReady(() => {
      this.watchExplorers();
      this.schedule();
    });
    this.plugin.register(() => this.dispose());
  }

  schedule = (): void => {
    if (this.frame !== null) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = null;
      this.refresh();
    });
  };

  private explorerEls(): HTMLElement[] {
    return this.plugin.app.workspace.getLeavesOfType("file-explorer").map((leaf) => leaf.view.containerEl);
  }

  /** Watches each open file explorer for added rows; forgets closed ones. */
  private watchExplorers(): void {
    const current = new Set(this.explorerEls());
    for (const [el, observer] of this.observers) {
      if (current.has(el)) continue;
      observer.disconnect();
      this.observers.delete(el);
    }
    for (const el of current) {
      if (this.observers.has(el)) continue;
      // Only rows coming and going: the decoration itself changes classes
      // and styles, never children, so it can't retrigger this.
      const observer = new MutationObserver(this.schedule);
      observer.observe(el, { childList: true, subtree: true });
      this.observers.set(el, observer);
    }
  }

  private refresh(): void {
    const multiAgent = this.plugin.experience === "multi-agent";
    const colours = multiAgent ? this.noteColours() : new Map<string, string[]>();
    const opened = multiAgent ? this.openedRing() : null;
    for (const explorer of this.explorerEls()) {
      explorer.querySelectorAll<HTMLElement>(".nav-file-title[data-path], .nav-folder-title[data-path]").forEach((row) => {
        // A folder in a group is kept as its path and a "/" (see groupEntries.ts).
        const path = (row.dataset.path ?? "") + (row.hasClass("nav-folder-title") ? "/" : "");
        const found = colours.get(path);
        if (found) decorate(row, found);
        else if (row.hasClass(NOTE_CLASS)) undecorate(row);
        if (opened?.paths.has(path)) {
          row.addClass(OPENED_CLASS);
          row.setCssProps({ "--terminus-opened-ring": opened.colour });
        } else if (row.hasClass(OPENED_CLASS)) unring(row);
      });
    }
  }

  /** The selected group's "Claude also opened", and its colour. */
  private openedRing(): { paths: Set<string>; colour: string } | null {
    const group = this.plugin.groupStore.get(this.plugin.groupStore.activeGroupId);
    if (!group || !isOpenGroup(group)) return null;
    return { paths: new Set(this.plugin.groups.claudeOpened(group.id).map((file) => file.path)), colour: group.color };
  }

  /** Vault path → the colours of the open groups it's a note in. */
  private noteColours(): Map<string, string[]> {
    const colours = new Map<string, string[]>();
    for (const group of this.plugin.groupStore.list()) {
      if (!isOpenGroup(group)) continue;
      for (const path of group.notes) colours.set(path, [...(colours.get(path) ?? []), group.color]);
    }
    return colours;
  }

  private dispose(): void {
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    for (const observer of this.observers.values()) observer.disconnect();
    this.observers.clear();
    for (const explorer of this.explorerEls()) {
      explorer.querySelectorAll<HTMLElement>(`.${NOTE_CLASS}`).forEach(undecorate);
      explorer.querySelectorAll<HTMLElement>(`.${OPENED_CLASS}`).forEach(unring);
    }
  }
}

function decorate(row: HTMLElement, colours: string[]): void {
  row.addClass(NOTE_CLASS);
  // Further groups' dots are shadows of the first, each a step to its left.
  const more = colours.slice(1).map((colour, i) => `${-(i + 1) * DOT_STEP_PX}px 0 0 ${colour}`);
  row.setCssProps({
    "--terminus-note-dot": colours[0] ?? "",
    "--terminus-note-dots-more": more.length > 0 ? more.join(", ") : "none",
    "--terminus-note-dots-room": `${colours.length * DOT_STEP_PX}px`,
  });
}

function undecorate(row: HTMLElement): void {
  row.removeClass(NOTE_CLASS);
  row.setCssProps({ "--terminus-note-dot": "", "--terminus-note-dots-more": "", "--terminus-note-dots-room": "" });
}

function unring(row: HTMLElement): void {
  row.removeClass(OPENED_CLASS);
  row.setCssProps({ "--terminus-opened-ring": "" });
}
