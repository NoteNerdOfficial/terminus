import { ItemView, Notice, Platform, Scope, setIcon, setTooltip, type Modifier, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { guestPageForWebContentsId, webContentsIdOf, type GuestPage } from "terminus-node-bridge";
import { AgentCursor, type Expression } from "./agentCursor";
import { BrowserDriver, type BrowserActivity } from "./BrowserDriver";
import { prettySelector, type EditHints } from "./editTargets";
import type { EditTarget } from "./pinPlace";
import { isAllowedBrowserUrl } from "./policy";
import type { AgentBrowser } from "./AgentBrowser";
import { ReviewLayer } from "./ReviewLayer";
import type { ReviewNote } from "./review";
import { withoutQuery } from "./sites";

export const AGENT_BROWSER_VIEW_TYPE = "terminus-agent-browser";

/** Its own session, in memory only: nothing the agent's pages store
 *  (cookies, localStorage) survives a restart, and none of it is shared
 *  with Obsidian's Web viewer, where the user may be signed in to things. */
export const AGENT_BROWSER_PARTITION = "terminus-agent-browser";

const ERR_ABORTED = -3;
/** How long the edge and the cursor's bubble stay after the last action. */
const ACTING_MS = 2500;
/** How long after the file behind the page changes to reload it: an agent
 *  often writes a file several times in a row. Longer for a note, whose
 *  page a site may have to build again, and which Obsidian saves as the
 *  user types. */
const SOURCE_SETTLE_MS = 400;
const NOTE_SETTLE_MS = 1500;
/** While the user is writing a comment, a reload would lose it: wait. */
const COMPOSING_RETRY_MS = 1000;
/** How long the companion stays at each part of the page an edit changes
 *  before going on to the next: its glide, and a beat to see it there. */
const EDIT_STOP_MS = 900;
/** How long a session's companion stays on a page it was editing, in a
 *  browser no agent has otherwise, once its turn is over (or, for a
 *  session whose turns Terminus can't see, once its edits stop). */
const EDIT_LINGER_MS = 5000;
/** How long the scan line keeps sweeping after the last edit is shown. */
const SCAN_AFTER_MS = 2500;
/** Edits come in bursts faster than they can be shown: the oldest stops
 *  beyond this many are skipped, so the companion keeps up. */
const MAX_EDIT_STOPS = 6;

/** A Claude session about to change a file the page is built from (see
 *  AgentBrowser.agentEditing). */
export interface AgentEdit {
  /** Its terminal (hook token). */
  token: string;
  name: string;
  color: string | null;
  /** The file's name, for when nothing on the page can be pointed at. */
  file: string;
  /** One per changed part of the file (see editTargets.ts). */
  hints: EditHints[];
  /** Whether the file is known to be the page's or one it loads, rather
   *  than any web file a session edited while this page was showing: only
   *  then is the edit shown without anything on the page to point at. */
  known: boolean;
}

interface EditStop extends Omit<AgentEdit, "hints"> {
  hints: EditHints | null;
}

export interface AgentBrowserViewState {
  url?: string;
  /** The terminal (hook token) of the agent driving it. */
  ownerToken?: string;
  ownerLabel?: string;
}

declare global {
  /** Electron's <webview>, which Obsidian's desktop app allows. */
  interface HTMLElementTagNameMap {
    webview: HTMLElement;
  }
}

/** The extra fields Electron puts on a <webview>'s DOM events. */
interface FailLoadEvent extends Event {
  errorCode: number;
  errorDescription: string;
  validatedURL: string;
  isMainFrame: boolean;
}
interface NavigateEvent extends Event {
  url: string;
}
interface StartNavigationEvent extends NavigateEvent {
  isMainFrame: boolean;
  isInPlace: boolean;
}
interface TitleEvent extends Event {
  title: string;
}

/**
 * A browser an agent drives: a <webview> in its own locked-down session
 * that only opens pages on this computer (see AgentBrowser for the policy,
 * StaticSites for how a folder is served).
 *
 * Three things say an agent is at the wheel, all in its group's colour: a
 * strip along the top (who, and where); while it acts, a thin edge around
 * the page; and its own cursor on the page, with a small companion that
 * moves to each element it clicks or types into, acts it out and says what
 * it's doing (see AgentCursor).
 *
 * Doesn't survive a restart: the agent and the address it was served at
 * are both gone by then, so AgentBrowser closes any that Obsidian restores.
 */
export class AgentBrowserView extends ItemView {
  private state: AgentBrowserViewState = {};
  private webview: HTMLElement | null = null;
  private page: GuestPage | null = null;
  private ready: Promise<GuestPage> | null = null;
  private resolveReady: ((page: GuestPage) => void) | null = null;
  private title = "";
  /** The blank page the view starts on is dropped from history once a real
   *  page has loaded, so going back can't land there. */
  private historyCleared = false;
  /** Set once the first page has loaded; later ones get a reaction. */
  private loadedOnce = false;
  /** The page it was opened at, where the home button goes. For a plugin
   *  site it may carry the site's token, so it's never shown or saved. */
  private homeUrl: string | null = null;
  private urlEl: HTMLElement | null = null;
  private ownerEl: HTMLElement | null = null;
  private noticeEl: HTMLElement | null = null;
  private iconEl: HTMLElement | null = null;
  private reviewButton: HTMLElement | null = null;
  private notesButton: HTMLElement | null = null;
  private review: ReviewLayer | null = null;
  private offReview: (() => void) | null = null;
  private cursor: AgentCursor | null = null;
  private actingTimer = 0;
  /** The session whose edits the companion is showing, in a browser it
   *  may not otherwise have: its name and colour while it's there. */
  private editor: { token: string; name: string; color: string | null } | null = null;
  private editStops: EditStop[] = [];
  /** Stops that came while the tab was hidden: shown once it's on screen. */
  private missedStops: EditStop[] = [];
  /** A session's companion came at the start of its turn while the tab was
   *  hidden: it walks on once the tab is on screen. */
  private pendingArrival: BrowserActivity | null = null;
  /** The sessions that have edited the page now showing, whose companion
   *  comes back at the start of their next turn (see turnStarting). */
  private readonly editedBy = new Set<string>();
  private editedPage: string | null = null;
  private visibilityFrame = 0;
  private showingEdits = false;
  private editorTimer = 0;
  private scanTimer = 0;
  private sourceTimer = 0;
  /** Vault files changed since the page was last brought up to date. */
  private readonly changedFiles = new Set<string>();
  /** Off, a change to the page's files marks Reload instead of reloading.
   *  Per tab and never saved, so it can't stay off unnoticed. */
  private liveReload = true;
  /** Whether the page's files changed since it last loaded. */
  private stale = false;
  private reloadButton: HTMLElement | null = null;
  private companionButton: HTMLElement | null = null;
  private liveReloadButton: HTMLElement | null = null;
  /** A reload in progress, and whether another was asked for meanwhile. */
  private reloading: Promise<void> | null = null;
  private reloadAgain = false;
  /** Folders served for this view, stopped when it closes. */
  readonly servedSiteIds = new Set<string>();
  /** What agents drive the page through. */
  readonly driver = new BrowserDriver((action) => this.keepingFocus(action));
  /** What agents call it (`b1`); given by AgentBrowser when it opens. */
  publicId = "";
  /** The plugin site it shows (see sites.ts), if it was opened as one. */
  registeredSiteId: string | null = null;
  /** That site's first address, which may carry its token: never shown,
   *  saved or handed to an agent. */
  secretUrl: string | null = null;
  /** Terminals the user sent review notes to: their agents can reach this
   *  browser as if they'd opened it, to check their work and answer. */
  readonly sharedWith = new Set<string>();

  constructor(
    leaf: WorkspaceLeaf,
    private readonly browser: AgentBrowser
  ) {
    super(leaf);
  }

  getViewType(): string {
    return AGENT_BROWSER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.title || (this.ownerToken ? "Agent browser" : "Terminus browser");
  }

  getIcon(): string {
    return "globe";
  }

  get ownerToken(): string | null {
    return this.state.ownerToken ?? null;
  }

  getState(): Record<string, unknown> {
    // A plugin site's address can carry its token; the layout file is no place for it.
    const url = this.registeredSiteId && this.state.url ? withoutQuery(this.state.url) : this.state.url;
    return { ...this.state, url };
  }

  /** The address showing now, or null before the first page. */
  currentUrl(): string | null {
    try {
      return this.page && !this.page.isDestroyed() ? this.page.getURL() : (this.state.url ?? null);
    } catch {
      return this.state.url ?? null;
    }
  }

  /** Where to go back to a note's page: on a plugin site, at the site's
   *  address now (its port can change between runs). */
  urlForPage(note: ReviewNote): string {
    const now = this.currentUrl();
    if (this.registeredSiteId && now) {
      try {
        const target = new URL(note.href);
        return new URL(target.pathname, new URL(now).origin).toString();
      } catch {
        // Fall through.
      }
    }
    return note.href;
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const next = (state ?? {}) as AgentBrowserViewState;
    const urlChanged = next.url !== undefined && next.url !== this.state.url;
    this.state = { ...this.state, ...next };
    await super.setState(state, result);
    this.renderStrip();
    if (urlChanged && next.url) await this.navigate(next.url);
  }

  async onOpen(): Promise<void> {
    this.browser.prepareSession();
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("terminus-agent-browser");

    const bar = contentEl.createDiv({ cls: "terminus-agent-browser-bar" });
    // Doubles as Home: back to the page it was opened at.
    this.iconEl = this.barButton(bar, "globe", "Home", () => void this.goHome());
    this.iconEl.addClass("terminus-agent-browser-icon");
    const back = this.barButton(bar, "arrow-left", "Back", () => {
      if (this.page?.canGoBack()) this.page.goBack();
    });
    back.addClass("terminus-agent-browser-back");
    this.ownerEl = bar.createSpan({ cls: "terminus-agent-browser-owner" });
    this.urlEl = bar.createSpan({ cls: "terminus-agent-browser-url" });
    // Review is the one labelled control: it changes what a click on the
    // page does, so its state has to be readable at a glance.
    this.reviewButton = bar.createEl("button", { cls: "terminus-review-toggle", attr: { type: "button", "aria-pressed": "false" } });
    setIcon(this.reviewButton.createSpan({ cls: ["terminus-review-icon", "terminus-review-toggle-icon"] }), "crosshair");
    this.reviewButton.createSpan({ cls: "terminus-review-toggle-label", text: "Review" });
    setTooltip(this.reviewButton, "Click elements on the page to comment on them");
    this.reviewButton.addEventListener("click", () => void this.review?.togglePicking());
    this.notesButton = this.barButton(bar, "messages-square", "Comments", () => this.review?.toggleTray());
    this.notesButton.addClass("terminus-agent-browser-notes");
    this.companionButton = this.barButton(bar, "bot", "Agent's companion", () => void this.browser.setCompanionShown(!this.browser.companionShown));
    this.companionButton.addClass("terminus-agent-browser-companion");
    this.liveReloadButton = this.barButton(bar, "refresh-cw", "Live reload", () => this.toggleLiveReload());
    this.liveReloadButton.addClass("terminus-agent-browser-live-reload");
    this.reloadButton = this.barButton(bar, "rotate-cw", "Reload", () => void this.reloadReporting());
    this.reloadButton.addClass("terminus-agent-browser-reload");
    this.renderReloadButtons();
    this.renderCompanion();
    this.noticeEl = contentEl.createDiv({ cls: "terminus-agent-browser-notice" });
    this.noticeEl.hide();

    // The page, with the agent's edge, ripples and cursor laid over it. The
    // overlays take no pointer events, so they never get in the user's way;
    // review pins (ReviewLayer) are the one exception. The review tray sits
    // beside the page.
    const body = contentEl.createDiv({ cls: "terminus-agent-browser-body" });
    const stage = body.createDiv({ cls: "terminus-agent-browser-stage" });

    // The partition has to be set before the element is attached; Obsidian
    // strips preload scripts and Node access from every <webview> as it
    // attaches. No `allowpopups`, so window.open goes nowhere.
    const webview = stage.createEl("webview", {
      cls: "terminus-agent-browser-page",
      attr: { partition: AGENT_BROWSER_PARTITION, src: "about:blank" },
    });
    this.ready = new Promise((resolve) => (this.resolveReady = resolve));
    webview.addEventListener("dom-ready", () => {
      this.onDomReady();
      // Remembers the user's clicks on each page, for retracing them to a
      // review pin on a screen only clicks reach (see TAP_RECORDER).
      void this.driver.installTapRecorder();
      // Cmd/Ctrl+R while the page itself has focus, where the view's own
      // keymap below never sees the key.
      void this.driver.installShortcuts(Platform.isMacOS);
    });
    webview.addEventListener("did-start-navigation", (e) => this.onStartNavigation(e as StartNavigationEvent));
    webview.addEventListener("did-navigate", (e) => this.onNavigated((e as NavigateEvent).url, false));
    webview.addEventListener("did-navigate-in-page", (e) => this.onNavigated((e as NavigateEvent).url, true));
    webview.addEventListener("page-title-updated", (e) => this.onTitle((e as TitleEvent).title));
    webview.addEventListener("did-fail-load", (e) => this.onFailLoad(e as FailLoadEvent));
    this.webview = webview;

    // While a session's edits come in, a scan line sweeps down the page.
    stage.createDiv({ cls: "terminus-agent-browser-scan" }).createDiv({ cls: "terminus-agent-browser-scan-sweep" });
    stage.createDiv({ cls: "terminus-agent-browser-edge" });
    this.driver.onActivity = (activity) => this.showActivity(activity);
    this.driver.onConsoleError = (message) => this.express("alarm", { doing: "Console error:", target: message });
    this.driver.onShortcut = () => this.reloadFromKeyboard();
    try {
      this.cursor = new AgentCursor(stage, this.state.ownerLabel ?? "Agent");
    } catch (err) {
      // Only decoration: the browser works the same without it.
      console.error("Terminus: couldn't draw the agent's cursor", err);
    }

    try {
      this.review = new ReviewLayer(this, this.browser, stage, body);
      this.review.onModeChange = () => this.renderReviewButtons();
      this.offReview = this.browser.review.onChange(() => this.renderReviewButtons());
    } catch (err) {
      console.error("Terminus: couldn't set up review mode", err);
    }
    this.registerDomEvent(contentEl, "keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.review?.handleEscape()) event.preventDefault();
    });
    // Cmd/Ctrl+R (and with Shift) reloads, as in a browser, while the view
    // has focus. Its own scope rather than a command's default hotkey, so
    // it never takes the key anywhere else in Obsidian.
    this.scope = new Scope(this.app.scope);
    for (const modifiers of [["Mod"], ["Mod", "Shift"]] as Modifier[][]) {
      this.scope.register(modifiers, "r", () => {
        this.reloadFromKeyboard();
        return false;
      });
    }

    this.renderStrip();
    this.renderReviewButtons();
  }

  private barButton(bar: HTMLElement, icon: string, label: string, onClick: () => void): HTMLElement {
    const button = bar.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": label } });
    setIcon(button, icon);
    setTooltip(button, label);
    button.addEventListener("click", onClick);
    return button;
  }

  private renderReviewButtons(): void {
    const review = this.review;
    const picking = review?.isPicking ?? false;
    this.reviewButton?.toggleClass("is-active", picking);
    this.reviewButton?.setAttr("aria-pressed", String(picking));
    this.reviewButton?.querySelector(".terminus-review-toggle-label")?.setText(picking ? "Reviewing" : "Review");
    const notes = review?.notesHere() ?? [];
    const waiting = notes.filter((n) => n.status === "fixed" || n.status === "answered").length;
    const open = notes.filter((n) => n.status !== "resolved").length;
    if (this.notesButton) {
      this.notesButton.toggleClass("is-active", review?.trayOpen ?? false);
      this.notesButton.dataset.count = open ? String(open) : "";
      this.notesButton.toggleClass("has-answers", waiting > 0);
      setTooltip(this.notesButton, waiting ? `Comments: ${waiting} to check` : open ? `Comments (${open})` : "Comments");
    }
  }

  async onClose(): Promise<void> {
    this.review?.dispose();
    this.review = null;
    this.offReview?.();
    this.offReview = null;
    window.clearTimeout(this.actingTimer);
    window.clearTimeout(this.sourceTimer);
    window.clearTimeout(this.editorTimer);
    window.clearTimeout(this.scanTimer);
    this.editStops = [];
    this.missedStops = [];
    this.pendingArrival = null;
    window.cancelAnimationFrame(this.visibilityFrame);
    this.cursor?.dispose();
    this.driver.onActivity = null;
    this.driver.onConsoleError = null;
    this.driver.onShortcut = null;
    this.driver.dispose();
    this.browser.viewClosed(this);
    this.page = null;
    this.webview = null;
  }

  /** The page, once the <webview> has attached. */
  whenReady(): Promise<GuestPage> {
    if (!this.ready) return Promise.reject(new Error("The browser view isn't open"));
    return this.ready;
  }

  /** Opens an address. Throws for one the agent browser doesn't allow. */
  async navigate(url: string): Promise<void> {
    if (!isAllowedBrowserUrl(url)) throw new Error(`The agent browser only opens pages on this computer, not ${url}`);
    this.homeUrl ??= url;
    this.state.url = url;
    this.noticeEl?.hide();
    this.renderStrip();
    const page = await this.whenReady();
    await page.loadURL(url).catch((err: unknown) => {
      // A load that's replaced by another one (or a redirect) rejects with
      // ERR_ABORTED; did-fail-load reports anything that really failed.
      // Electron words it either way: "ERR_ABORTED (-3)" or just "(-3)".
      if (!/ERR_ABORTED|\(-3\)/.test(String(err))) throw err;
    });
    if (!this.historyCleared) {
      page.clearHistory();
      this.historyCleared = true;
    }
  }

  /**
   * Reloads the page, brought up to date first. A plugin's site may serve a
   * copy it built from the vault, which an edit to the vault file doesn't
   * change, so the site is asked to refresh it (BrowserSite.refresh); and
   * one whose server restarted since is opened at its new address. A reload
   * asked for while one is running runs once that one is done, so a change
   * made meanwhile isn't missed. Throws, after reloading, with what the site
   * said when it couldn't bring the page up to date.
   */
  reloadPage(): Promise<void> {
    if (this.reloading) {
      this.reloadAgain = true;
      return this.reloading;
    }
    const run = async (): Promise<void> => {
      let problem: string | null;
      do {
        this.reloadAgain = false;
        problem = await this.reloadOnce();
      } while (this.reloadAgain);
      if (problem) throw new Error(problem);
    };
    this.reloading = run().finally(() => (this.reloading = null));
    return this.reloading;
  }

  private async reloadOnce(): Promise<string | null> {
    const page = await this.whenReady();
    const url = this.currentUrl();
    let problem: string | null = null;
    if (this.registeredSiteId && url && /^https?:/i.test(url)) {
      problem = await this.browser.refreshSitePage(this, url);
      const moved = await this.browser.movedSiteUrl(this, url);
      if (moved) {
        await this.navigate(moved);
        return problem;
      }
    }
    page.reload();
    return problem;
  }

  private async reloadReporting(): Promise<void> {
    try {
      await this.reloadPage();
    } catch (err) {
      new Notice(`Terminus: ${err instanceof Error ? err.message : String(err)}`, 8000);
    }
  }

  /** Cmd/Ctrl+R, from the toolbar or the page. Not while a comment is
   *  being written: a reload would lose it, and a shortcut is easy to hit
   *  by accident (the Reload button still reloads). */
  private reloadFromKeyboard(): void {
    if (this.review?.isComposing) {
      new Notice("Terminus: finish or cancel the comment first; reloading would lose it.");
      return;
    }
    void this.reloadReporting();
  }

  /** The home button: back to the page the browser was opened at. A plugin
   *  site whose server has moved since is opened at its new address. */
  private async goHome(): Promise<void> {
    let url = this.homeUrl;
    if (!url) return;
    if (this.registeredSiteId) url = (await this.browser.movedSiteUrl(this, url)) ?? url;
    try {
      await this.navigate(url);
    } catch (err) {
      new Notice(`Terminus: ${err instanceof Error ? err.message : String(err)}`, 8000);
    }
  }

  /**
   * From AgentBrowser when a file the page is built from changes (its vault
   * path): once the writes have settled, reloads the page, unless its site
   * says the page shows the change already, as Vault Publisher's Edit mode
   * does. With live reload off, Reload is marked instead.
   */
  sourceChanged(source: string, vaultPath: string): void {
    this.changedFiles.add(vaultPath);
    window.clearTimeout(this.sourceTimer);
    const delay = /\.md$/i.test(source) ? NOTE_SETTLE_MS : SOURCE_SETTLE_MS;
    const fire = async (): Promise<void> => {
      if (this.review?.isComposing) {
        this.sourceTimer = window.setTimeout(() => void fire(), COMPOSING_RETRY_MS);
        return;
      }
      const url = this.currentUrl();
      const changed = [...this.changedFiles];
      this.changedFiles.clear();
      if (!url || !(await this.browser.sitePageNeedsReload(this, url, changed))) return;
      if (this.liveReload) {
        void this.reloadReporting();
      } else {
        this.stale = true;
        this.renderReloadButtons();
      }
    };
    this.sourceTimer = window.setTimeout(() => void fire(), delay);
  }

  /** Whether the page reloads by itself when its files change. */
  get liveReloading(): boolean {
    return this.liveReload;
  }

  /** Turning it back on catches up with what changed while it was off. */
  toggleLiveReload(): void {
    this.liveReload = !this.liveReload;
    this.renderReloadButtons();
    if (this.liveReload && this.stale) void this.reloadReporting();
  }

  /** Shows or hides the agent's companion, as the toolbar toggle has it
   *  for every browser (see AgentBrowser.setCompanionShown). */
  renderCompanion(): void {
    const shown = this.browser.companionShown;
    this.contentEl.toggleClass("hides-companion", !shown);
    if (!shown) {
      this.editStops = [];
      window.clearTimeout(this.scanTimer);
      this.contentEl.removeClass("is-agent-scanning");
    }
    const button = this.companionButton;
    if (!button) return;
    setIcon(button, shown ? "bot" : "bot-off");
    // Highlighted when off, the state to notice, as Live reload is.
    button.toggleClass("is-active", !shown);
    button.setAttr("aria-pressed", String(shown));
    const label = shown
      ? "Agent's companion is shown: it acts out what an agent does here, goes where it's editing, and a scan line sweeps the page while it edits. Click to hide them"
      : "Agent's companion is hidden. Click to show it acting out what an agent does, where it's editing, and the scan line while it edits";
    button.setAttr("aria-label", label);
    setTooltip(button, label);
  }

  private renderReloadButtons(): void {
    const live = this.liveReload;
    if (this.liveReloadButton) {
      setIcon(this.liveReloadButton, live ? "refresh-cw" : "refresh-cw-off");
      // Highlighted when off, the state to notice.
      this.liveReloadButton.toggleClass("is-active", !live);
      this.liveReloadButton.setAttr("aria-pressed", String(live));
      const label = live
        ? "Live reload is on: the page reloads when its files change. Click to turn off"
        : "Live reload is off: changes to the page's files wait for Reload. Click to turn on";
      this.liveReloadButton.setAttr("aria-label", label);
      setTooltip(this.liveReloadButton, label);
    }
    if (this.reloadButton) {
      this.reloadButton.toggleClass("is-stale", this.stale);
      const label = this.stale ? "Reload: the page's files have changed" : "Reload";
      this.reloadButton.setAttr("aria-label", label);
      setTooltip(this.reloadButton, label);
    }
  }

  /**
   * Runs an agent's click without taking the user's keyboard focus: a click
   * into the page moves focus to the <webview>, so whatever had it (the
   * agent's terminal, a note being typed in) gets it back. If the user had
   * already clicked into the page themselves, it stays there.
   */
  private async keepingFocus(action: () => Promise<void>): Promise<void> {
    const doc = this.contentEl.doc;
    const previous = doc.activeElement;
    try {
      await action();
    } finally {
      if (this.webview && doc.activeElement === this.webview && previous !== this.webview) {
        if (previous?.instanceOf(HTMLElement) && previous !== doc.body) previous.focus();
        else this.webview.blur();
      }
    }
  }

  /**
   * Whether the page is on screen. A <webview> in a background tab has no
   * size, and Electron never answers a screenshot of it.
   */
  isShown(): boolean {
    return (this.webview?.offsetWidth ?? 0) > 0 && (this.webview?.offsetHeight ?? 0) > 0;
  }

  private onDomReady(): void {
    if (this.page || !this.webview) return;
    const id = webContentsIdOf(this.webview);
    const page = id === null ? null : guestPageForWebContentsId(id);
    if (!page) return;
    // Keeps a prototype's timers and animations at full speed while it's
    // behind another tab, so what the agent sees matches what it would.
    page.setBackgroundThrottling(false);
    this.page = page;
    this.driver.attach(page);
    this.resolveReady?.(page);
  }

  /**
   * A page navigation the session refuses never reaches did-fail-load: it
   * starts and quietly stops, so a click on an outside link would look like
   * nothing happened. Says why instead.
   */
  private onStartNavigation(event: StartNavigationEvent): void {
    if (!event.isMainFrame || event.isInPlace) return;
    if (isAllowedBrowserUrl(event.url)) {
      this.noticeEl?.hide();
      return;
    }
    this.showNotice(`Didn't open ${event.url}: the agent browser only opens pages on this computer.`);
    this.express("sad", { doing: "Not allowed:", target: event.url });
  }

  private onNavigated(url: string, inPage: boolean): void {
    if (url === "about:blank" && this.state.url && this.state.url !== url) return;
    if (url !== "about:blank" && !inPage) {
      const page = withoutQuery(url);
      if (page !== this.editedPage) {
        this.editedPage = page;
        this.editedBy.clear();
      }
      if (this.loadedOnce) this.express("wow");
      this.loadedOnce = true;
      if (this.stale) {
        this.stale = false;
        this.renderReloadButtons();
      }
    }
    this.state.url = url;
    this.renderStrip();
    this.review?.pageChanged();
    this.renderReviewButtons();
    this.app.workspace.requestSaveLayout();
  }

  private onTitle(title: string): void {
    this.title = title;
    (this.leaf as { updateHeader?: () => void }).updateHeader?.();
  }

  private onFailLoad(event: FailLoadEvent): void {
    if (!event.isMainFrame || event.errorCode === ERR_ABORTED) return;
    const shown = this.browser.displayUrl(event.validatedURL, this);
    this.showNotice(`Couldn't open ${shown} (${event.errorDescription || event.errorCode}). Is the server running?`);
    this.express("sad", { doing: "Couldn't open", target: shown });
  }

  /** A face from the agent's companion for a moment that matters (see AgentCursor). */
  express(expression: Expression, say?: { doing: string; target: string }): void {
    // The companion is the agent's: a browser no agent has is the user's
    // alone, but for a session editing its page.
    if (!this.hasAgent() && !this.editor) return;
    this.cursor?.express(expression, say);
  }

  /** From AgentBrowser when a session's status changes: the companion stays
   *  awake while any session it stands for is mid-turn. */
  syncAwake(): void {
    // A session editing this page keeps its companion here until its turn
    // ends, then for a while longer (see holdEditor). A new turn begun in
    // that while calls the countdown off. Only started once: the store
    // changes for many things after a turn ends (usage, say), and each
    // must not put the countdown back to the start.
    if (this.editor) {
      if (this.browser.sessionWorking(this.editor.token)) {
        window.clearTimeout(this.editorTimer);
        this.editorTimer = 0;
      } else if (!this.editorTimer) {
        this.holdEditor();
      }
    }
    const tokens = [this.editor?.token ?? null, this.ownerToken, ...this.sharedWith];
    this.cursor?.setAwake(tokens.some((token) => token !== null && this.browser.sessionWorking(token)));
  }

  private hasAgent(): boolean {
    return this.ownerToken !== null || this.sharedWith.size > 0;
  }

  /** Shows what the agent just did: the edge while it's acting, and its
   *  cursor acting it out (see AgentCursor). */
  private showActivity(activity: BrowserActivity): void {
    if (!this.hasAgent()) return;
    this.act(activity);
  }

  private act(activity: BrowserActivity): void {
    const { contentEl } = this;
    contentEl.addClass("is-agent-acting");
    window.clearTimeout(this.actingTimer);
    this.actingTimer = window.setTimeout(() => {
      contentEl.removeClass("is-agent-acting");
      this.cursor?.rest();
    }, ACTING_MS);
    this.cursor?.show(activity);
  }

  /**
   * From AgentBrowser: a Claude session is about to change a file this page
   * is built from. Its companion goes to each part of the page the edit
   * changes in turn and says what it is, Pen-style, before the page
   * reloads with the change. Nothing, with the companion hidden. Any session's, the user's own browser
   * included: the companion is shown in its name and colour while it works.
   */
  agentEditing(edit: AgentEdit): void {
    if (!this.cursor || !this.browser.companionShown) return;
    if (edit.known) this.editedBy.add(edit.token);
    const stops: EditStop[] = edit.hints.length ? edit.hints.map((hints) => ({ ...edit, hints })) : [{ ...edit, hints: null }];
    this.editStops.push(...stops);
    if (this.editStops.length > MAX_EDIT_STOPS) this.editStops.splice(0, this.editStops.length - MAX_EDIT_STOPS);
    if (!this.showingEdits) void this.showEdits();
  }

  private async showEdits(): Promise<void> {
    this.showingEdits = true;
    try {
      for (let stop = this.editStops.shift(); stop; stop = this.editStops.shift()) {
        const shown = await this.showEdit(stop).catch((err: unknown) => {
          console.error("Terminus: couldn't show the agent's edit", err);
          return false;
        });
        if (shown) await new Promise((resolve) => window.setTimeout(resolve, EDIT_STOP_MS));
      }
    } finally {
      this.showingEdits = false;
    }
  }

  /** One stop: where it goes, in order of how sure it is. Returns whether
   *  anything was shown. */
  private async showEdit(stop: EditStop): Promise<boolean> {
    if (!this.cursor) return false;
    if (!this.isShown()) {
      this.missStop(stop);
      return false;
    }
    const hints = stop.hints ? [stop.hints] : [];
    // The comment the user left on what's being edited...
    let pin = this.review?.pinForEdit(stop.token, hints, false) ?? null;
    // ...else what the edit names on the page...
    const found: EditTarget | null = pin || !stop.hints ? null : await this.driver.findEditTarget(stop.hints);
    // ...else, for the page's own file, the one comment the session is on.
    if (!pin && !found && stop.known) pin = this.review?.pinForEdit(stop.token, hints, true) ?? null;
    if (!pin && !found && !stop.known) return false;

    this.startEditing(stop);
    if (pin) {
      this.act({ verb: "Editing", target: `comment ${pin.id.slice(1)}`, point: { x: pin.x, y: pin.y } });
    } else if (found) {
      this.act({ verb: "Editing", target: editLabel(found), point: { x: found.x, y: found.y } });
    } else {
      this.act({ verb: "Editing", target: stop.file });
    }
    return true;
  }

  /** Shows the session that's editing as the companion's, for a while. */
  private startEditing(stop: EditStop): void {
    this.attachEditor(stop);
    this.contentEl.addClass("is-agent-scanning");
    window.clearTimeout(this.scanTimer);
    this.scanTimer = window.setTimeout(() => this.contentEl.removeClass("is-agent-scanning"), EDIT_STOP_MS + SCAN_AFTER_MS);
  }

  /** Makes the session the companion's, here until its turn is over. */
  private attachEditor(session: { token: string; name: string; color: string | null }): void {
    const changed = this.editor?.token !== session.token;
    this.editor = { token: session.token, name: session.name, color: session.color };
    this.contentEl.addClass("is-agent-editing");
    if (changed) this.renderStrip();
    this.holdEditor();
  }

  /**
   * An edit while the tab is hidden, where nothing can be pointed at: kept
   * for when it's on screen (see visibilityChanged). For the page's own
   * files the session is the companion's already, so it's there however
   * late the tab is brought up during the turn.
   */
  private missStop(stop: EditStop): void {
    this.missedStops.push(stop);
    if (this.missedStops.length > MAX_EDIT_STOPS) this.missedStops.splice(0, this.missedStops.length - MAX_EDIT_STOPS);
    if (stop.known) this.attachEditor(stop);
  }

  /**
   * From AgentBrowser: a session's turn is starting, and it edited this
   * page before or its prompt names the page's file. Its companion comes
   * now rather than at the first edit, and stays through the turn's
   * reading and thinking. Not for a browser that is the session's own,
   * whose companion is there already.
   */
  turnStarting(session: { token: string; name: string; color: string | null; file: string }): void {
    if (!this.cursor || !this.browser.companionShown) return;
    if (this.ownerToken === session.token || this.sharedWith.has(session.token)) return;
    this.attachEditor(session);
    const arrival: BrowserActivity = { verb: "Read", target: session.file };
    if (this.isShown()) this.act(arrival);
    else this.pendingArrival = arrival;
  }

  /** Whether this session edited the page now showing. */
  editedBySession(token: string): boolean {
    return this.editedBy.has(token);
  }

  /** Obsidian calls this when the view is resized, which includes its tab
   *  being brought up. */
  onResize(): void {
    this.visibilityChanged();
  }

  /**
   * The tab may have come on screen (AgentBrowser calls this when the
   * active tab or the layout changes): what the companion missed while it
   * was hidden is shown now, after the layout settles.
   */
  visibilityChanged(): void {
    window.cancelAnimationFrame(this.visibilityFrame);
    this.visibilityFrame = window.requestAnimationFrame(() => {
      this.visibilityFrame = 0;
      if (!this.isShown()) return;
      if (this.missedStops.length) {
        this.pendingArrival = null;
        this.editStops.push(...this.missedStops.splice(0));
        if (this.editStops.length > MAX_EDIT_STOPS) this.editStops.splice(0, this.editStops.length - MAX_EDIT_STOPS);
        if (!this.showingEdits) void this.showEdits();
      } else if (this.pendingArrival) {
        const arrival = this.pendingArrival;
        this.pendingArrival = null;
        if (this.editor) this.act(arrival);
      }
    });
  }

  /**
   * Keeps the editing session's companion on the page while its turn goes
   * on, edits or not: Claude often reads or thinks for longer than one
   * edit shows for, and in a browser no agent has, the companion is only
   * on screen while a session is editing (the is-agent-editing class).
   * Once the turn is over it lingers, dozing, and then goes. syncAwake,
   * called whenever a session's status changes, starts that countdown.
   */
  private holdEditor(): void {
    window.clearTimeout(this.editorTimer);
    this.editorTimer = 0;
    if (!this.editor || this.browser.sessionWorking(this.editor.token)) return;
    this.editorTimer = window.setTimeout(() => {
      this.editorTimer = 0;
      this.editor = null;
      // A turn that's over isn't acted out when the tab comes up later.
      this.missedStops = [];
      this.pendingArrival = null;
      this.contentEl.removeClass("is-agent-editing");
      this.renderStrip();
    }, ACTING_MS + EDIT_LINGER_MS);
  }

  private showNotice(text: string): void {
    this.noticeEl?.setText(text);
    this.noticeEl?.show();
  }

  /** After the user shares the browser with an agent. */
  refreshStrip(): void {
    this.renderStrip();
  }

  private renderStrip(): void {
    const color = this.editor ? this.editor.color : this.browser.agentColor(this.ownerToken ?? [...this.sharedWith][0] ?? null);
    if (color) this.contentEl.style.setProperty("--terminus-agent-color", color);
    else this.contentEl.style.removeProperty("--terminus-agent-color");
    this.contentEl.toggleClass("has-agent", this.hasAgent());
    const owner = this.state.ownerLabel;
    const shared = [...this.sharedWith].map((token) => this.browser.terminalName(token));
    this.cursor?.setName(this.editor?.name ?? owner ?? shared[0] ?? "Agent");
    this.syncAwake();
    if (this.iconEl) setIcon(this.iconEl, owner || shared.length ? "bot" : "globe");
    // Only said when there's someone to name: a browser of the user's own needs no label.
    this.ownerEl?.setText(owner ? `Driven by ${owner}` : shared.length ? `Shared with ${shared.join(", ")}` : "");
    this.ownerEl?.toggle(Boolean(owner || shared.length));
    const url = this.state.url ?? "";
    const shown = this.browser.displayUrl(url, this);
    this.urlEl?.setText(shown);
    if (this.urlEl) setTooltip(this.urlEl, this.registeredSiteId ? shown : url);
  }
}

/** What the bubble calls the part of the page an edit changes. */
function editLabel(target: EditTarget): string {
  const where = { above: " (above)", below: " (below)", left: " (to the left)", right: " (to the right)", hidden: " (out of sight)" };
  const what = target.text ? `“${target.text.length > 40 ? `${target.text.slice(0, 39)}…` : target.text}”` : prettySelector(target.selector ?? "") || "the page";
  return what + (target.offscreen ? where[target.offscreen] : "");
}

