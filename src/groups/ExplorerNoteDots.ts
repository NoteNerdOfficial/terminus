import { isOpenGroup } from "../state/GroupStore";
import type TerminusPlugin from "../main";

const NOTE_CLASS = "terminus-group-note";
/** Room each further dot takes, left of the first (see custom.css). */
const DOT_STEP_PX = 9;

/**
 * A dot in a Terminus group's colour after each file in the file explorer
 * that's one of the group's notes, one per open group it's in (Multi-agent
 * only). The dot itself is CSS (`.terminus-group-note::after`); this sets
 * the class and the colours on the explorer's rows.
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

  private schedule = (): void => {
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
    const colours = this.plugin.experience === "multi-agent" ? this.noteColours() : new Map<string, string[]>();
    for (const explorer of this.explorerEls()) {
      explorer.querySelectorAll<HTMLElement>(".nav-file-title[data-path]").forEach((row) => {
        const found = colours.get(row.dataset.path ?? "");
        if (found) decorate(row, found);
        else if (row.hasClass(NOTE_CLASS)) undecorate(row);
      });
    }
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
