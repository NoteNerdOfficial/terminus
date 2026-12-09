/**
 * Browser shortcuts that have to work while the page itself has focus.
 * A key pressed inside the <webview> goes to the page, never to Obsidian's
 * keymap, so the view's own Scope (see AgentBrowserView) only covers focus
 * on its toolbar. The page gets a small listener instead (shortcutScript),
 * which hands the shortcut back through a private debugger binding: it
 * leaves nothing in the page's console, which agents read.
 */

/** The Runtime.addBinding name the page calls. */
export const SHORTCUT_BINDING = "__terminusShortcut";

/** What the page can ask for. */
export type BrowserShortcut = "reload";

export interface ShortcutKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat: boolean;
}

/**
 * Cmd+R on a Mac, Ctrl+R elsewhere; Shift too, as a browser's hard reload.
 * Held keys repeat, and one press should reload once. Self-contained, since
 * shortcutScript embeds its source in the page.
 */
export function isReloadKey(e: ShortcutKey, mac: boolean): boolean {
  if (e.repeat || e.altKey || (e.key !== "r" && e.key !== "R")) return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/**
 * Run in each page: catches the reload key before the page's own handlers
 * (capture phase, on the window) and hands it to the binding. Installed
 * once per document; does nothing if the binding isn't there.
 */
export function shortcutScript(mac: boolean): string {
  return `(() => {
  if (window.__terminusShortcuts) return;
  window.__terminusShortcuts = true;
  const isReloadKey = ${isReloadKey.toString()};
  window.addEventListener("keydown", (e) => {
    if (!isReloadKey(e, ${mac ? "true" : "false"})) return;
    const send = window.${SHORTCUT_BINDING};
    if (typeof send !== "function") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send("reload");
  }, true);
})()`;
}

/** The shortcut a binding call names, or null for anything else. */
export function shortcutFromBinding(params: unknown): BrowserShortcut | null {
  const p = params as { name?: unknown; payload?: unknown } | null;
  return p?.name === SHORTCUT_BINDING && p.payload === "reload" ? "reload" : null;
}
