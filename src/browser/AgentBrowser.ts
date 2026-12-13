import { Notice, TFile, type WorkspaceLeaf } from "obsidian";
import {
  pathRelative,
  configureBrowserSession,
  fileKind,
  isElectronRemoteAvailable,
  makeDirRecursive,
  osTempDir,
  pathBasename,
  pathDirname,
  pathJoin,
  realPathIfExists,
  writeFileBytes,
} from "terminus-node-bridge";
import type TerminusPlugin from "../main";
import { AGENT_BROWSER_PARTITION, AGENT_BROWSER_VIEW_TYPE, AgentBrowserView } from "./AgentBrowserView";
import { isAllowedBrowserUrl, isHtmlPath, isServableRelativePath, parseServeRequest } from "./policy";
import { ReviewBook, composeReviewPrompt, siteOfPageKey, type NotePage, type ReviewNote } from "./review";
import { editHints, isWebSource, type EditHints } from "./editTargets";
import { pageDependsOn, promptNamesFile } from "./pageFiles";
import { isUnderPath, movedPath, servedPageMoved } from "./pageMoves";
import { BrowserSiteRegistry, siteNeedsReload, withoutQuery } from "./sites";
import { StaticSites } from "./StaticSites";

export type BrowserPlacement = "tab" | "split-right" | "split-down";

export interface OpenBrowserSpec {
  url: string;
  /** The agent's terminal (hook token); absent when the user opened it. */
  ownerToken?: string;
  ownerLabel?: string;
  placement: BrowserPlacement;
  /** Opens beside this leaf (the agent's terminal) rather than the active one. */
  near?: WorkspaceLeaf;
  /** A folder served for this view; stopped when the view closes. */
  siteId?: string;
  /** The registered site it opens (see sites.ts), whose first address is
   *  never shown because it may carry the site's token. */
  registeredSiteId?: string;
  /** False to open it in the background. */
  focus?: boolean;
}

/**
 * The agent browser: browser views agents can drive, the locked-down
 * session they share, and the folders served for them. Local only: a view
 * opens pages on this computer (localhost, 127.0.0.1, [::1]) and nothing
 * else, enforced by the session for every page and frame load, redirects
 * included, not just by the view.
 */
export class AgentBrowser {
  readonly sites: StaticSites;
  /** Local sites other plugins offer (see sites.ts and TerminusApi). */
  readonly registry = new BrowserSiteRegistry();
  /** Review notes for the Obsidian session (see review.ts). */
  readonly review = new ReviewBook();
  private sessionPrepared = false;
  private nextId = 1;
  /** The vault's folder with symlinks resolved, once known: a served
   *  folder's path is resolved, so a vault file is matched both ways. */
  private vaultRealBase: string | null = null;

  constructor(private readonly plugin: TerminusPlugin) {
    this.sites = new StaticSites(() => plugin.reviewServer.getPort());
  }

  /** Called once from onload. */
  register(): void {
    this.plugin.registerView(AGENT_BROWSER_VIEW_TYPE, (leaf) => new AgentBrowserView(leaf, this));
    this.plugin.reviewServer.setStaticHandler((req, res) => this.sites.handle(req, res));
    // A view restored from the last run has no agent and no served folder.
    this.plugin.app.workspace.onLayoutReady(() => {
      for (const leaf of this.plugin.app.workspace.getLeavesOfType(AGENT_BROWSER_VIEW_TYPE)) leaf.detach();
    });
    // An edit to the file behind a page shows without a Reload: Obsidian
    // reports changes made outside it too, such as an agent's.
    void realPathIfExists(this.plugin.getVaultBasePath()).then((real) => (this.vaultRealBase = real));
    this.plugin.registerEvent(this.plugin.app.vault.on("modify", (file) => this.vaultFileChanged(file.path)));
    // Review notes follow their page when its file is renamed or moved, and
    // say so rather than pin themselves onto an error page when it's deleted.
    this.plugin.registerEvent(this.plugin.app.vault.on("rename", (file, oldPath) => this.vaultFileMoved(oldPath, file.path)));
    this.plugin.registerEvent(this.plugin.app.vault.on("delete", (file) => this.vaultFileDeleted(file.path)));
    this.plugin.registerEvent(this.plugin.app.vault.on("create", (file) => this.vaultFileCreated(file.path)));
    // An HTML file's menu in the file list: open it here.
    this.plugin.registerEvent(
      this.plugin.app.workspace.on("file-menu", (menu, file, source) => {
        if (source !== "file-explorer-context-menu" || !(file instanceof TFile) || !isHtmlPath(file.path) || !this.available()) return;
        menu.addItem((item) =>
          item
            .setTitle("Open in Terminus browser")
            .setIcon("globe")
            .setSection("open")
            .onClick(() => {
              void this.openVaultFileForUser(file.path).catch((err: unknown) => {
                new Notice(`Terminus: ${err instanceof Error ? err.message : String(err)}`, 8000);
              });
            })
        );
      })
    );
    // The companion stays awake while its session works in the terminal.
    this.plugin.agentSessionStore.on("change", () => {
      for (const view of this.views()) view.syncAwake();
    });
    // A tab brought up shows what its companion missed while hidden.
    const visibilityChanged = (): void => {
      for (const view of this.views()) view.visibilityChanged();
    };
    this.plugin.registerEvent(this.plugin.app.workspace.on("active-leaf-change", visibilityChanged));
    this.plugin.registerEvent(this.plugin.app.workspace.on("layout-change", visibilityChanged));
  }

  /** Mid-turn: working, or paused on a question for the user. */
  sessionWorking(token: string): boolean {
    const status = this.plugin.agentSessionStore.get(token)?.status;
    return status === "working" || status === "needs-attention";
  }

  private vaultBases(): string[] {
    const base = this.plugin.getVaultBasePath();
    return this.vaultRealBase && this.vaultRealBase !== base ? [base, this.vaultRealBase] : [base];
  }

  /** A file or folder in the vault was renamed or moved: notes on pages
   *  built from it move with it where Terminus knows the page's new
   *  address, and are orphaned where it doesn't. */
  private vaultFileMoved(oldPath: string, newPath: string): void {
    const moves: Parameters<ReviewBook["relocate"]>[0] = [];
    const lost = new Map<string, string[]>();
    for (const base of this.vaultBases()) {
      const from = pathJoin(base, oldPath);
      const to = pathJoin(base, newPath);
      for (const note of this.review.fromSource(from)) {
        const source = movedPath(note.sourcePath!, from, to);
        if (source === null) continue;
        const served = servedPageMoved(note, source);
        if (served) {
          moves.push({ id: note.id, ...served, sourcePath: source });
        } else {
          const where = movedPath(this.vaultRelative(note.sourcePath!) ?? oldPath, oldPath, newPath) ?? newPath;
          lost.set(where, [...(lost.get(where) ?? []), note.id]);
        }
      }
    }
    // Notes orphaned by an earlier move: home again when the file is
    // renamed back, else following it to where it's gone now.
    const home: string[] = [];
    for (const note of this.review.all()) {
      const to = note.orphaned?.why === "moved" ? note.orphaned.to : undefined;
      if (to === undefined) continue;
      const now = movedPath(to, oldPath, newPath);
      if (now === null) continue;
      if (note.sourcePath && this.vaultRelative(note.sourcePath) === now) home.push(note.id);
      else lost.set(now, [...(lost.get(now) ?? []), note.id]);
    }
    // A file moved onto a deleted one's path, as a save through a temporary
    // file can look: the deleted one is back.
    const to = this.vaultBases().map((base) => pathJoin(base, newPath));
    for (const note of this.review.all()) {
      if (note.orphaned?.why === "deleted" && note.sourcePath !== null && to.includes(note.sourcePath)) home.push(note.id);
    }
    this.review.relocate(moves);
    this.review.restore(home);
    for (const [where, ids] of lost) this.review.orphan(ids, "moved", where);
  }

  /** A file or folder in the vault was deleted: its pages' notes are orphaned. */
  private vaultFileDeleted(path: string): void {
    const ids = new Set<string>();
    for (const base of this.vaultBases()) for (const note of this.review.fromSource(pathJoin(base, path))) ids.add(note.id);
    for (const note of this.review.all()) {
      if (note.orphaned?.why === "moved" && note.orphaned.to !== undefined && isUnderPath(note.orphaned.to, path)) ids.add(note.id);
    }
    this.review.orphan([...ids], "deleted");
  }

  /** A file is back where a deleted one was (an undo, or an agent writing
   *  it again): its notes are pinned on it again. */
  private vaultFileCreated(path: string): void {
    const paths = this.vaultBases().map((base) => pathJoin(base, path));
    const back = this.review.all().filter((note) => note.orphaned?.why === "deleted" && note.sourcePath !== null && paths.includes(note.sourcePath));
    this.review.restore(back.map((note) => note.id));
  }

  /** A vault file's path inside the vault, or null when it's outside. */
  private vaultRelative(path: string): string | null {
    for (const base of this.vaultBases()) {
      if (path !== base && isUnderPath(path, base)) return path.slice(base.replace(/[\\/]+$/, "").length + 1).replace(/\\/g, "/");
    }
    return null;
  }

  /**
   * After a page loads: whether the file behind it is there. A file
   * deleted outside the vault, where no vault event says so, shows up
   * here, as a not-found page whose notes would otherwise be pinned on it.
   * Only a served folder's page is orphaned this way: a registered site's
   * sourceFor may name something other than a file, and its files are in
   * the vault, where a delete is an event. Any page whose file is there
   * gets its deleted notes back.
   */
  async checkPageSource(view: AgentBrowserView, url: string): Promise<void> {
    const source = this.sourceFor(view, url);
    if (!source) return;
    const notes = this.review.forPage(this.pageKey(view, url));
    if (notes.length === 0) return;
    const kind = await fileKind(source).catch(() => undefined);
    if (kind === undefined) return; // Couldn't tell: change nothing.
    if (kind !== null) this.review.restore(notes.filter((note) => note.orphaned?.why === "deleted").map((note) => note.id));
    else if (this.servedFile(view, url)) this.review.orphan(notes.filter((note) => !note.orphaned).map((note) => note.id), "deleted");
  }

  /** Whether browsers show an agent's companion (the toolbar's toggle). */
  get companionShown(): boolean {
    return this.plugin.settings.showBrowserCompanion;
  }

  /** From any browser's toolbar: shows or hides the companion in all of
   *  them, and remembers it. */
  async setCompanionShown(shown: boolean): Promise<void> {
    this.plugin.settings.showBrowserCompanion = shown;
    for (const view of this.views()) view.renderCompanion();
    await this.plugin.saveSettings();
  }

  /** The current page's address and file, for moving notes onto it. */
  pageFor(view: AgentBrowserView): (NotePage & { pageTitle: string }) | null {
    const url = view.currentUrl();
    if (!url || url === "about:blank") return null;
    return {
      pageKey: this.pageKey(view, url),
      pageUrl: this.displayUrl(url, view),
      href: url.split(/[?#]/, 1)[0] ?? url,
      sourcePath: this.sourceFor(view, url),
      pageTitle: view.getDisplayText(),
    };
  }

  /**
   * From a terminal's hooks: its Claude session is about to change a file
   * (or, for a shell command, just has, before the page reloads with it).
   * Every browser showing a page built from that file sends the
   * session's companion to the parts the change touches (see
   * AgentBrowserView.agentEditing). A page whose files Terminus can't tell,
   * such as a dev server's, is searched for any web file's edit, and shows
   * it only when something on the page matches. Never throws: the edit
   * goes ahead whatever happens here.
   */
  agentEditing(token: string, change: { filePath: string; oldText: string; newText: string }): void {
    try {
      if (!this.available() || !this.companionShown) return;
      const bases = this.vaultBases();
      const paths = this.pathVariants(change.filePath);
      let hints: EditHints[] | null = null;
      // Hidden tabs too: one keeps the edit for when it's brought up.
      for (const view of this.views()) {
        const url = view.currentUrl();
        if (!url || url === "about:blank") continue;
        const source = this.sourceFor(view, url);
        const known = source !== null && paths.some((path) => pageDependsOn(source, path, bases));
        if (!known && (source !== null || !isWebSource(change.filePath))) continue;
        hints ??= editHints(change.filePath, change.oldText, change.newText);
        if (!known && hints.length === 0) continue;
        view.agentEditing({
          token,
          name: this.terminalName(token),
          color: this.agentColor(token),
          file: pathBasename(change.filePath),
          hints,
          known,
        });
      }
    } catch (err) {
      console.error("Terminus: couldn't show the agent's edit in the browser", err);
    }
  }

  /**
   * From a terminal's UserPromptSubmit hook: its Claude session's turn is
   * starting. A browser showing a page the session edited before, or one
   * whose file the prompt names, has the session's companion come now
   * rather than at the first edit (see AgentBrowserView.turnStarting).
   * Never throws: the prompt goes ahead whatever happens here.
   */
  turnStarted(token: string, prompt: string | undefined): void {
    try {
      if (!this.available() || !this.companionShown) return;
      for (const view of this.views()) {
        const url = view.currentUrl();
        if (!url || url === "about:blank") continue;
        const source = this.sourceFor(view, url);
        if (!view.editedBySession(token) && !(source !== null && promptNamesFile(prompt, source))) continue;
        view.turnStarting({
          token,
          name: this.terminalName(token),
          color: this.agentColor(token),
          file: source !== null ? pathBasename(source) : this.displayUrl(url, view),
        });
      }
    } catch (err) {
      console.error("Terminus: couldn't bring the agent's companion to the browser", err);
    }
  }

  /** A path, and the same path through the vault's real folder or its
   *  symlinked one, so a file is matched however it was named. */
  private pathVariants(path: string): string[] {
    const out = [path];
    const base = this.plugin.getVaultBasePath();
    const real = this.vaultRealBase;
    if (!real || real === base) return out;
    for (const [from, to] of [[base, real], [real, base]] as const) {
      if (isUnderPath(path, from)) out.push(pathJoin(to, path.slice(from.replace(/[\\/]+$/, "").length + 1)));
    }
    return out;
  }

  private vaultFileChanged(vaultPath: string): void {
    const base = this.plugin.getVaultBasePath();
    const paths = [pathJoin(base, vaultPath)];
    if (this.vaultRealBase && this.vaultRealBase !== base) paths.push(pathJoin(this.vaultRealBase, vaultPath));
    const bases = [base, ...(this.vaultRealBase ? [this.vaultRealBase] : [])];
    for (const view of this.views()) {
      const url = view.currentUrl();
      if (!url) continue;
      const source = this.sourceFor(view, url);
      if (source && paths.some((path) => pageDependsOn(source, path, bases))) view.sourceChanged(source, vaultPath);
    }
  }

  /**
   * Whether changes to these vault files need the page reloaded: a
   * registered site may say its page already shows them (see
   * BrowserSite.shouldReload). Any other page always does.
   */
  sitePageNeedsReload(view: AgentBrowserView, url: string, vaultPaths: string[]): Promise<boolean> {
    const site = view.registeredSiteId ? this.registry.get(view.registeredSiteId) : undefined;
    return siteNeedsReload(site, url, vaultPaths);
  }

  /**
   * Brings a registered site's page up to date before it's reloaded (see
   * BrowserSite.refresh). Returns the site's complaint, or null.
   */
  async refreshSitePage(view: AgentBrowserView, url: string): Promise<string | null> {
    const site = view.registeredSiteId ? this.registry.get(view.registeredSiteId) : undefined;
    if (!site?.refresh) return null;
    try {
      await site.refresh(url);
      return null;
    } catch (err) {
      return `${site.name}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Where a registered site's page is now, when the site has moved to
   * another address since it was opened (its server restarted on another
   * port, as a plugin reload does); null when it hasn't. The same page and
   * fragment, at the address the site gives now, token and all.
   */
  async movedSiteUrl(view: AgentBrowserView, url: string): Promise<string | null> {
    if (!view.registeredSiteId) return null;
    const fresh = await this.siteUrl(view.registeredSiteId).catch(() => null);
    if (!fresh) return null;
    try {
      const now = new URL(url);
      const next = new URL(fresh);
      if (next.origin === now.origin) return null;
      next.pathname = now.pathname;
      next.hash = now.hash;
      return next.toString();
    } catch {
      return null;
    }
  }

  /** Called from onunload. */
  unload(): void {
    for (const leaf of this.plugin.app.workspace.getLeavesOfType(AGENT_BROWSER_VIEW_TYPE)) leaf.detach();
    this.sites.clear();
    this.registry.clear();
    this.plugin.reviewServer.setStaticHandler(null);
  }

  /** False when this Obsidian doesn't give plugins the Electron access the
   *  browser needs. */
  available(): boolean {
    return isElectronRemoteAvailable();
  }

  /** Locks the session down before its first page loads. */
  prepareSession(): void {
    if (this.sessionPrepared) return;
    configureBrowserSession(AGENT_BROWSER_PARTITION, { allowNavigation: isAllowedBrowserUrl });
    this.sessionPrepared = true;
  }

  views(): AgentBrowserView[] {
    return this.plugin.app.workspace
      .getLeavesOfType(AGENT_BROWSER_VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view): view is AgentBrowserView => view instanceof AgentBrowserView);
  }

  /**
   * Serves a file's folder (or a folder) and returns the address to open:
   * the file itself, or the folder's index.html. Which folders an agent may
   * serve is the caller's decision; this serves whatever it's given.
   */
  async serve(path: string, ownerToken: string | null): Promise<{ url: string; siteId: string }> {
    const kind = await fileKind(path);
    if (kind === null) throw new Error(`Nothing at ${path}`);
    const folder = kind === "directory" ? path : pathDirname(path);
    const site = await this.sites.serve(folder, ownerToken);
    const entry = kind === "directory" ? "" : encodeURIComponent(pathBasename(path));
    return { url: site.baseUrl + entry, siteId: site.id };
  }

  async open(spec: OpenBrowserSpec): Promise<AgentBrowserView> {
    if (!this.available()) throw new Error("This version of Obsidian doesn't let plugins drive a browser view");
    if (!isAllowedBrowserUrl(spec.url)) throw new Error(`The agent browser only opens pages on this computer, not ${spec.url}`);
    this.prepareSession();
    const { workspace } = this.plugin.app;
    if (spec.near) workspace.setActiveLeaf(spec.near, { focus: false });
    const leaf =
      spec.placement === "tab"
        ? workspace.getLeaf("tab")
        : workspace.getLeaf("split", spec.placement === "split-down" ? "horizontal" : "vertical");
    await leaf.setViewState({
      type: AGENT_BROWSER_VIEW_TYPE,
      active: spec.focus === true,
      state: { ownerToken: spec.ownerToken, ownerLabel: spec.ownerLabel },
    });
    const view = leaf.view;
    if (!(view instanceof AgentBrowserView)) {
      leaf.detach();
      throw new Error("The browser view couldn't be opened");
    }
    view.publicId = `b${this.nextId++}`;
    if (spec.siteId) view.servedSiteIds.add(spec.siteId);
    if (spec.registeredSiteId) {
      view.registeredSiteId = spec.registeredSiteId;
      view.secretUrl = spec.url;
    }
    await view.navigate(spec.url);
    if (spec.focus) await workspace.revealLeaf(leaf);
    return view;
  }

  /**
   * The address a registered site opens at, from the plugin that offers it.
   * Throws with the plugin's own message when it can't be opened.
   */
  async siteUrl(id: string): Promise<string> {
    const site = this.registry.get(id);
    if (!site) throw new Error(`No site "${id}". The plugin that offers it may be off.`);
    // The plugin's own message, said as the site's: "Build a preview first".
    const opened = await Promise.resolve()
      .then(() => site.open())
      .then(
        (value): { url: unknown } => ({ url: value }),
        (err: unknown): { error: string } => ({ error: err instanceof Error ? err.message : String(err) })
      );
    if ("error" in opened) throw new Error(`${site.name}: ${opened.error}`);
    const url = opened.url;
    if (typeof url !== "string" || !isAllowedBrowserUrl(url) || url === "about:blank") {
      throw new Error(`${site.name} didn't give an address on this computer to open`);
    }
    return url;
  }

  /** The user opening a page or a registered site themselves: not an
   *  agent's, so no agent can reach it until the user sends it notes. */
  async openForUser(target: { url: string } | { siteId: string }, placement: BrowserPlacement = "tab"): Promise<AgentBrowserView> {
    if ("siteId" in target) {
      const url = await this.siteUrl(target.siteId);
      return this.open({ url, registeredSiteId: target.siteId, placement, focus: true });
    }
    return this.open({ url: target.url, placement, focus: true });
  }

  /** The user opening a vault file, such as an HTML page from the file
   *  list: its folder is served, as for an agent's `browser open --path`,
   *  and stops being served when the view closes. */
  async openVaultFileForUser(vaultPath: string, placement: BrowserPlacement = "tab"): Promise<AgentBrowserView> {
    return this.openServedFileForUser(pathJoin(this.plugin.getVaultBasePath(), vaultPath), placement);
  }

  /**
   * The user opening a file by its path, such as an HTML file a terminal
   * printed: only one inside one of `roots` (the vault and the terminal's
   * folder, the folders an agent may open too), and not a dotfile or under
   * a dot-folder. Null when it isn't one, so the caller can open it the
   * way it would have otherwise.
   */
  async openFileForUser(absolutePath: string, roots: string[], placement: BrowserPlacement = "tab"): Promise<AgentBrowserView | null> {
    const real = await realPathIfExists(absolutePath);
    if (!real) return null;
    const realRoots = (await Promise.all(roots.map((root) => realPathIfExists(root)))).filter((root): root is string => root !== null);
    if (!realRoots.some((root) => isServableRelativePath(pathRelative(root, real)))) return null;
    return this.openServedFileForUser(real, placement);
  }

  private async openServedFileForUser(path: string, placement: BrowserPlacement): Promise<AgentBrowserView> {
    const { url, siteId } = await this.serve(path, null);
    try {
      return await this.open({ url, siteId, placement, focus: true });
    } catch (err) {
      this.sites.revoke(siteId);
      throw err;
    }
  }

  /** Closes the browsers agents opened: when the user turns the browser or
   *  agent control off. Browsers the user opened stay, and agents lose the
   *  access to them that review notes gave. */
  closeAgentBrowsers(): void {
    for (const view of this.views()) {
      if (view.ownerToken) view.leaf.detach();
      else view.sharedWith.clear();
    }
  }

  /**
   * Which page a review note belongs to: the served folder and the path in
   * it for a prototype, the registered site and path for a plugin's site
   * (its port and token change between runs), or the address without its
   * query otherwise.
   */
  pageKey(view: AgentBrowserView, url: string): string {
    const served = this.servedFile(view, url);
    if (served) return `file:${served.root}/${served.relative}`;
    if (view.registeredSiteId) {
      try {
        return `site:${view.registeredSiteId}:${new URL(url).pathname}`;
      } catch {
        // Fall through.
      }
    }
    return withoutQuery(url);
  }

  /** The file a page was built from, when Terminus can tell: the file
   *  itself for a served folder, or what the registered site says. */
  sourceFor(view: AgentBrowserView, url: string): string | null {
    const served = this.servedFile(view, url);
    if (served) return pathJoin(served.root, served.relative);
    if (view.registeredSiteId) {
      const site = this.registry.get(view.registeredSiteId);
      try {
        const source = site?.sourceFor?.(url);
        if (typeof source === "string" && source) return pathJoin(this.plugin.getVaultBasePath(), source);
      } catch {
        // The site doesn't know; the note goes without a file.
      }
    }
    return null;
  }

  private servedFile(view: AgentBrowserView, url: string): { root: string; relative: string } | null {
    let path: string;
    try {
      path = new URL(url).pathname;
    } catch {
      return null;
    }
    const request = parseServeRequest(path);
    if (request.kind !== "file" || !view.servedSiteIds.has(request.siteId)) return null;
    const site = this.sites.get(request.siteId);
    if (!site) return null;
    const relative = request.wantsDirectory ? [...request.segments, "index.html"].join("/") : request.segments.join("/");
    return { root: site.root, relative };
  }

  // ---- Sending review notes ----

  /** A terminal's name, for "Waiting on …". */
  terminalName(token: string | null): string {
    return (token && this.plugin.findTerminalView(token)?.getDisplayText()) || "the agent";
  }

  /**
   * The Claude sessions review notes can go to: the agent that opened the
   * browser first, then ones it was shared with, then every other running
   * session, in workspace order.
   */
  reviewTargets(view: AgentBrowserView): { token: string; label: string; reason: string }[] {
    const running = this.plugin.groups
      .terminals()
      .filter((terminal) => this.plugin.agentSessionStore.get(terminal.hookToken)?.running);
    const rank = (token: string): number => (token === view.ownerToken ? 0 : view.sharedWith.has(token) ? 1 : 2);
    return running
      .map((terminal) => ({
        token: terminal.hookToken,
        label: terminal.getDisplayText(),
        reason: rank(terminal.hookToken) === 0 ? "Opened this browser" : rank(terminal.hookToken) === 1 ? "Has your earlier notes" : "",
      }))
      .sort((a, b) => rank(a.token) - rank(b.token));
  }

  /** Whether an agent can answer notes in the browser itself. */
  agentsCanReply(): boolean {
    return this.plugin.agentControlActive && this.plugin.settings.agentControl.browser && this.available();
  }

  reviewPrompt(view: AgentBrowserView, notes: ReviewNote[], canReply: boolean): string {
    const vault = this.plugin.getVaultBasePath();
    const url = view.currentUrl();
    const site = url ? siteOfPageKey(this.pageKey(view, url)) : null;
    const standingKeeps = this.review
      .all()
      .filter((note) => note.intent === "keep" && note.status !== "open" && !note.orphaned && site !== null && siteOfPageKey(note.pageKey) === site);
    return composeReviewPrompt(notes, {
      standingKeeps,
      browserId: canReply ? view.publicId : null,
      canReply,
      showPath: (path) => {
        const relative = pathRelative(vault, path);
        return relative && !relative.startsWith("..") ? relative : path;
      },
    });
  }

  /**
   * Sends open notes to a Claude session, queued so they arrive between its
   * turns, and lets that session reach this browser to check its work and
   * answer them. Returns what happened, for a notice.
   */
  sendReview(view: AgentBrowserView, notes: ReviewNote[], token: string): string {
    const open = notes.filter((note) => note.status === "open");
    if (open.length === 0) throw new Error("There are no new notes to send");
    const canReply = this.agentsCanReply();
    const name = this.terminalName(token);
    if (!this.plugin.queueGuidance(token, this.reviewPrompt(view, open, canReply))) {
      throw new Error(`Couldn't send to ${name}: its Claude session isn't running`);
    }
    if (canReply) view.sharedWith.add(token);
    view.refreshStrip();
    this.review.markSent(
      open.map((note) => note.id),
      token
    );
    const count = open.length === 1 ? "1 note" : `${open.length} notes`;
    const busy = this.plugin.agentSessionStore.get(token)?.status === "working";
    return busy ? `${count} queued for ${name}; it gets them when its turn ends` : `Sent ${count} to ${name}`;
  }

  /**
   * Sends open notes to a new Claude session in a new terminal: typed in
   * there for the user to send, and the browser shared with it so it can
   * answer and check its work, as with a session already running.
   */
  async sendReviewToNewSession(view: AgentBrowserView, notes: ReviewNote[]): Promise<string> {
    const open = notes.filter((note) => note.status === "open");
    if (open.length === 0) throw new Error("There are no new notes to send");
    const canReply = this.agentsCanReply();
    const name = `Review · ${view.getDisplayText()}`.slice(0, 48);
    const terminal = await this.plugin.startClaudeWith(this.reviewPrompt(view, open, canReply), name);
    if (!terminal) throw new Error("Couldn't open a new terminal");
    if (canReply) view.sharedWith.add(terminal.hookToken);
    view.refreshStrip();
    this.review.markSent(
      open.map((note) => note.id),
      terminal.hookToken
    );
    return `started ${terminal.getDisplayText()} with your ${open.length === 1 ? "comment" : "comments"} typed in. Press Enter to send.`;
  }

  /** Saves a picked element's image where the agent can Read it. */
  async saveReviewImage(noteKey: string, png: Uint8Array): Promise<string> {
    const folder = pathJoin(osTempDir(), "terminus-browser");
    await makeDirRecursive(folder);
    const path = pathJoin(folder, `review-${noteKey}-${Date.now()}.png`);
    await writeFileBytes(path, png);
    return path;
  }

  /** The colour of the agent's group, as a CSS value, or null when it has none. */
  agentColor(ownerToken: string | null): string | null {
    const terminal = ownerToken ? this.plugin.findTerminalView(ownerToken) : null;
    const group = terminal?.groupId ? this.plugin.groupStore.get(terminal.groupId) : undefined;
    return group?.color || null;
  }

  /** From the view as it closes. */
  viewClosed(view: AgentBrowserView): void {
    for (const id of view.servedSiteIds) this.sites.revoke(id);
    view.servedSiteIds.clear();
  }

  /** A served address as the folder's name and the path below it, rather
   *  than the random id it's served at. */
  displayUrl(url: string, view?: AgentBrowserView): string {
    // A registered site's first address may carry its token.
    if (view?.registeredSiteId) {
      const site = this.registry.get(view.registeredSiteId);
      const shown = withoutQuery(url);
      return site ? `${site.name} · ${safePath(shown)}` : shown;
    }
    for (const view of this.views()) {
      for (const id of view.servedSiteIds) {
        const site = this.sites.get(id);
        if (site && url.startsWith(site.baseUrl)) {
          return `${pathBasename(site.root)}/${safeDecode(url.slice(site.baseUrl.length).split(/[?#]/, 1)[0] ?? "")}`;
        }
      }
    }
    return url;
  }
}

function safePath(url: string): string {
  try {
    return safeDecode(new URL(url).pathname);
  } catch {
    return url;
  }
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
