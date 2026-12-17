import { setIcon, setTooltip } from "obsidian";
import { addedText, offerText } from "./noteOffer";

/** How long the offer stays without an answer; hovering it pauses this. */
const OFFER_MS = 8000;
/** How long "Added" stays once the offer is taken. */
const DONE_MS = 1600;

export interface OfferedNote {
  /** Vault path. */
  path: string;
  /** What the explorer calls it: no folder, no extension. */
  name: string;
}

/**
 * "Add tools to Terminus group “Website refresh”?  Add  ×", laid over the
 * terminal's bottom-right corner, beside where the activity chip shows.
 *
 * It never takes focus from the terminal: the user is in the middle of a
 * prompt, and ignoring the offer is the same as declining it. It fades by
 * itself; a later mention while it's up joins it rather than stacking a
 * second one.
 */
export class NoteOfferChip {
  private el: HTMLElement | null = null;
  private notes: OfferedNote[] = [];
  private timer: number | null = null;
  private hovered = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly opts: {
      /** Adds the files, resolving to the name of the group they went into
       *  (a new one when the terminal was in none), or null if it failed. */
      onAdd: (paths: string[]) => Promise<string | null>;
      /** Gives the keyboard back to the terminal after a click. */
      refocus: () => void;
    }
  ) {}

  /** The paths the offer on screen is asking about. */
  get showing(): string[] {
    return this.notes.map((note) => note.path);
  }

  /** `groupName` null: the terminal is in no group, and taking the offer
   *  starts one. */
  show(notes: readonly OfferedNote[], groupName: string | null, groupColor: string | null): void {
    this.notes = [...this.notes, ...notes];
    const el = this.ensureEl();
    el.empty();
    el.removeClass("is-done");
    el.setCssProps({ "--terminus-offer-color": groupColor ?? "var(--interactive-accent)" });
    el.createSpan({ cls: "terminus-note-offer-dot" });
    el.createSpan({ cls: "terminus-note-offer-text", text: offerText(this.notes.map((note) => note.name), groupName) });
    setTooltip(el, this.notes.map((note) => note.path).join("\n"), { placement: "top" });
    const add = el.createEl("button", { cls: "terminus-note-offer-add mod-cta", text: groupName === null ? "Start group" : "Add" });
    const close = el.createEl("button", { cls: "terminus-note-offer-close clickable-icon", attr: { "aria-label": "Not now" } });
    setIcon(close, "x");
    // Clicks only: no focus, no keyboard path, so typing goes on reaching
    // the terminal while the offer is up.
    for (const button of [add, close]) {
      button.tabIndex = -1;
      button.addEventListener("mousedown", (evt) => evt.preventDefault());
    }
    add.addEventListener("click", () => {
      const paths = this.showing;
      this.opts.refocus();
      const names = this.notes.map((note) => note.name);
      void this.opts.onAdd(paths).then((name) => (name === null ? this.hide() : this.done(name, names)));
    });
    close.addEventListener("click", () => {
      this.hide();
      this.opts.refocus();
    });
    el.addClass("is-shown");
    this.startTimer(OFFER_MS);
  }

  hide(): void {
    this.clearTimer();
    this.notes = [];
    this.el?.removeClass("is-shown");
  }

  dispose(): void {
    this.clearTimer();
    this.el?.remove();
    this.el = null;
  }

  private done(groupName: string, names: readonly string[]): void {
    const el = this.ensureEl();
    this.notes = [];
    el.empty();
    el.addClass("is-done");
    setIcon(el.createSpan({ cls: "terminus-note-offer-check" }), "check");
    el.createSpan({ cls: "terminus-note-offer-text", text: addedText(names, groupName) });
    this.startTimer(DONE_MS);
  }

  private ensureEl(): HTMLElement {
    if (this.el) return this.el;
    const el = this.container.createDiv({ cls: "terminus-note-offer" });
    el.addEventListener("mouseenter", () => {
      this.hovered = true;
      this.clearTimer();
    });
    el.addEventListener("mouseleave", () => {
      this.hovered = false;
      if (el.hasClass("is-shown")) this.startTimer(el.hasClass("is-done") ? DONE_MS : OFFER_MS / 2);
    });
    this.el = el;
    return el;
  }

  private startTimer(ms: number): void {
    this.clearTimer();
    if (this.hovered) return;
    this.timer = window.setTimeout(() => this.hide(), ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }
}
