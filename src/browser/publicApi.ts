import { App, Modal, Notice, Setting, SuggestModal, type WorkspaceLeaf } from "obsidian";
import type TerminusPlugin from "../main";
import type { BrowserPlacement } from "./AgentBrowser";
import { isAllowedBrowserUrl } from "./policy";
import type { BrowserSite } from "./sites";
import { type AgentLaunchSpec, planAgentLaunch } from "./agentLaunch";
import { fileExistsSync } from "terminus-node-bridge";
import { publicStatus } from "../agentApi/policy";
import { isOpenGroup } from "../state/GroupStore";

/** The workspace event Terminus fires once its API is ready, so a plugin
 *  that loaded first can register then. */
export const TERMINUS_API_READY_EVENT = "terminus:api-ready";

/**
 * What other plugins may call, as `app.plugins.getPlugin("terminus")?.api`.
 * Feature-detect it: Terminus may be missing, off, or older. Every method
 * works whether or not the user lets agents use the browser; that setting
 * only governs agents.
 *
 *   const api = app.plugins.getPlugin("terminus")?.api;
 *   if (api?.version >= 1) {
 *     const unregister = api.registerSite({ id: "my-preview", name: "My preview", open: async () => url });
 *     this.register(unregister);
 *   }
 *
 * Version 2 adds startAgents. Version 3 lets each session start in a
 * folder of its own (cwd), such as the codebase it works on. Version 4
 * lists the Claude sessions running now and sends one a message. Version 5
 * lists the open groups, and startAgents can add to one of them.
 */
export interface TerminusApi {
  readonly version: 5;
  /** False when this Obsidian doesn't let plugins show the browser. */
  browserAvailable(): boolean;
  /**
   * Offers a local site to the Terminus browser: the user can open it from
   * the "Open a local page in the browser" command, and agents (when the user lets
   * them use the browser) with `browser open --site <id>`. The address
   * open() returns is never shown to agents. Returns a function that
   * removes it; call that when your plugin unloads.
   */
  registerSite(site: BrowserSite): () => void;
  /** Opens a registered site, or a page on this computer, in a Terminus
   *  browser tab, for the user. */
  openInBrowser(target: { siteId: string } | { url: string }, options?: { placement?: BrowserPlacement }): Promise<void>;
  /**
   * Starts Claude sessions for the user, in a new group with the given
   * name or in an open one by its id, one terminal each, every one sent its
   * first message once Claude is ready. They show in the sidebar and the agent inbox like any other.
   * Arguments that bypass permission prompts are refused, and so is a
   * cwd that isn't there. Resolves with the group and each terminal's id.
   */
  startAgents(spec: AgentLaunchSpec): Promise<{ groupId: string; terminals: { name: string; id: string }[] }>;
  /** The groups in the sidebar's main list, in its order: not those settled
   *  or snoozed, and none when the user doesn't have groups turned on. */
  listGroups(): OpenGroup[];
  /** Brings a terminal startAgents opened to the front, by its id. False when it's gone. */
  showTerminal(id: string): Promise<boolean>;
  /** The Claude sessions running now, in every group, for the user to pick one to send a message to. */
  listAgents(): RunningAgent[];
  /**
   * Sends a message to a running Claude session, as if the user had queued
   * it from the agent inbox: it's typed in as soon as the session is free.
   * With show, its terminal comes to the front. Resolves false when the
   * session has ended or is gone.
   */
  sendToAgent(id: string, text: string, options?: { show?: boolean }): Promise<boolean>;
}

/** A group sessions can be started in. */
export interface OpenGroup {
  id: string;
  name: string;
  /** The vault path of its main note, or null. */
  note: string | null;
  /** Whether it's the selected group. */
  active: boolean;
  /** How many Claude sessions are running in it. */
  agents: number;
}

/** A Claude session running in a Terminus terminal. */
export interface RunningAgent {
  id: string;
  /** The terminal's name, as the sidebar shows it. */
  name: string;
  /** Its group's name, or null outside a group. */
  group: string | null;
  /** Its group's id, or null outside a group. Since version 5. */
  groupId: string | null;
  status: "working" | "blocked" | "done" | "idle";
  /** The folder its shell is in, when known. */
  cwd: string | null;
}

export function createTerminusApi(plugin: TerminusPlugin): TerminusApi {
  return Object.freeze({
    version: 5 as const,
    browserAvailable: () => plugin.agentBrowser.available(),
    registerSite: (site: BrowserSite) => plugin.agentBrowser.registry.register(site),
    openInBrowser: async (target: { siteId: string } | { url: string }, options?: { placement?: BrowserPlacement }) => {
      if (typeof target !== "object" || target === null) throw new Error("openInBrowser needs { siteId } or { url }");
      const placement = options?.placement ?? "tab";
      if ("siteId" in target && typeof target.siteId === "string") {
        await plugin.agentBrowser.openForUser({ siteId: target.siteId }, placement);
      } else if ("url" in target && typeof target.url === "string") {
        await plugin.agentBrowser.openForUser({ url: target.url }, placement);
      } else {
        throw new Error("openInBrowser needs { siteId } or { url }");
      }
    },
    startAgents: async (spec: AgentLaunchSpec) => {
      const plan = planAgentLaunch(spec);
      // A missing folder would quietly start the session in the vault instead: refuse it.
      for (const agent of plan.agents) if (agent.cwd && !fileExistsSync(agent.cwd)) throw new Error(`No folder at ${agent.cwd}`);
      const store = plugin.groupStore;
      const added = "id" in plan.group;
      const group = "id" in plan.group ? store.get(plan.group.id) : store.create();
      if (!group || (added && !isOpenGroup(group))) throw new Error("That group isn't open any more");
      if ("name" in plan.group) {
        store.rename(group.id, plan.group.name);
        if (plan.group.note && plugin.app.vault.getAbstractFileByPath(plan.group.note)) store.setNote(group.id, plan.group.note);
      }
      // Without a cwd a session starts in the vault, as promised, and not in the folder the user gave the group.
      const vault = added ? plugin.getVaultBasePath() : undefined;
      const terminals: { name: string; id: string }[] = [];
      let shown: string | null = null;
      for (const agent of plan.agents) {
        const view = await plugin.groups.newTerminal(group.id, false, { command: agent.command, prompt: agent.prompt, submit: true, name: agent.name, color: agent.color, cwd: agent.cwd ?? vault });
        if (!view) continue;
        terminals.push({ name: agent.name, id: view.publicId });
        // Selecting the group below shows the terminal last used in it: the first of the new ones.
        const leafId = (view.leaf as WorkspaceLeaf & { id?: string }).id;
        if (added && terminals.length === 1 && leafId) shown = leafId;
      }
      if (terminals.length === 0) {
        // Only a group made for this: one that was open already is the user's.
        if (!added) store.remove(group.id);
        throw new Error("The terminals couldn't be opened");
      }
      if (shown) store.setLastLeaf(group.id, shown);
      await plugin.groups.selectGroup(group.id, false);
      await plugin.revealSidebar(false);
      return { groupId: group.id, terminals };
    },
    listGroups: () => {
      if (plugin.experience !== "multi-agent") return [];
      const store = plugin.groupStore;
      return store
        .list()
        .filter(isOpenGroup)
        .map((group) => ({
          id: group.id,
          name: group.name,
          note: group.note,
          active: store.activeGroupId === group.id,
          agents: plugin.groups.terminalsIn(group.id).filter((view) => plugin.agentSessionStore.get(view.hookToken)?.running).length,
        }));
    },
    showTerminal: async (id: string) => {
      const view = plugin.groups.terminals().find((t) => t.publicId === id);
      if (!view) return false;
      await plugin.groups.showTab(view.leaf);
      return true;
    },
    listAgents: () => {
      const out: RunningAgent[] = [];
      for (const view of plugin.groups.terminals()) {
        const status = publicStatus(plugin.agentSessionStore.get(view.hookToken));
        if (status === "none" || status === "ended") continue;
        const group = view.groupId ? plugin.groupStore.get(view.groupId) : undefined;
        out.push({ id: view.publicId, name: view.getDisplayText(), group: group?.name ?? null, groupId: group?.id ?? null, status, cwd: view.shellCwd });
      }
      return out;
    },
    sendToAgent: async (id: string, text: string, options?: { show?: boolean }) => {
      if (typeof id !== "string" || typeof text !== "string" || !text.trim()) throw new Error("sendToAgent needs an id and some text");
      const view = plugin.groups.terminals().find((t) => t.publicId === id);
      if (!view || !plugin.queueGuidance(view.hookToken, text)) return false;
      if (options?.show) await plugin.groups.showTab(view.leaf);
      return true;
    },
  });
}

type Choice = { kind: "site"; site: BrowserSite } | { kind: "url" };

/** "Open in Terminus browser": the registered sites, and an address to type. */
export class OpenInBrowserModal extends SuggestModal<Choice> {
  constructor(
    app: App,
    private readonly plugin: TerminusPlugin
  ) {
    super(app);
    this.setPlaceholder("Open a site from your plugins, or a localhost address");
  }

  getSuggestions(query: string): Choice[] {
    const q = query.trim().toLowerCase();
    const sites: Choice[] = this.plugin.agentBrowser.registry
      .list()
      .filter((site) => !q || site.name.toLowerCase().includes(q) || site.id.includes(q))
      .map((site) => ({ kind: "site", site }));
    return [...sites, { kind: "url" }];
  }

  renderSuggestion(choice: Choice, el: HTMLElement): void {
    if (choice.kind === "site") {
      el.createDiv({ text: choice.site.name });
      if (choice.site.description) el.createEl("small", { text: choice.site.description, cls: "terminus-browser-muted" });
    } else {
      el.createDiv({ text: "Open a page on this computer…" });
      el.createEl("small", { text: "Such as http://localhost:5173 from a dev server", cls: "terminus-browser-muted" });
    }
  }

  onChooseSuggestion(choice: Choice): void {
    if (choice.kind === "url") {
      new UrlModal(this.app, (url) => void openReporting(this.plugin, { url })).open();
      return;
    }
    void openReporting(this.plugin, { siteId: choice.site.id });
  }
}

async function openReporting(plugin: TerminusPlugin, target: { siteId: string } | { url: string }): Promise<void> {
  try {
    await plugin.agentBrowser.openForUser(target);
  } catch (err) {
    new Notice(`Terminus: ${err instanceof Error ? err.message : String(err)}`, 8000);
  }
}

class UrlModal extends Modal {
  private value = "http://localhost:";
  private input: HTMLInputElement | null = null;

  constructor(
    app: App,
    private readonly onSubmit: (url: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("Open in Terminus browser");
    this.contentEl.createEl("p", {
      text: "The Terminus browser opens pages on this computer only (localhost, 127.0.0.1).",
      cls: "terminus-browser-muted",
    });
    new Setting(this.contentEl).setName("Address").addText((text) => {
      this.input = text.inputEl;
      text.setValue(this.value).onChange((value) => (this.value = value));
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          this.submit();
        }
      });
    });
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Open").setCta().onClick(() => this.submit()));
    window.setTimeout(() => this.input?.focus(), 0);
  }

  private submit(): void {
    let url = this.value.trim();
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url)) url = `http://${url}`;
    if (!isAllowedBrowserUrl(url) || url === "about:blank") {
      new Notice("Terminus: the browser only opens pages on this computer, such as http://localhost:5173");
      return;
    }
    this.close();
    this.onSubmit(url);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
