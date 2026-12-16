/**
 * How a Terminus group's tabs and its notes stay in step. Membership of a
 * note is by vault path (GroupStore `notes`); which tabs show in a group is
 * by leaf (GroupStore `tabGroups`). The rules joining them:
 *
 * - A tab in a group that shows a vault file makes that file one of the
 *   group's notes: opening a note there, following a link in it, or moving
 *   the tab into the group. Run at startup too, which is how tabs grouped
 *   before groups had notes become notes.
 * - Closing a tab changes nothing: the note stays in the group, "not open".
 * - Taking a note out of a group moves the group's tabs showing it out of
 *   the group too (they stay open, in every group), so the note doesn't
 *   come straight back by the first rule.
 *
 * Pure, so it's tested without Obsidian; GroupController feeds it tabs.
 */

/** One tab, as far as these rules care. */
export interface GroupTab {
  leafId: string;
  /** The group it's in, or null for a tab shown in every group. */
  groupId: string | null;
  /** Its view type: Terminus's own views never count as notes. */
  viewType: string;
  /** The vault path it shows, if any. */
  file: string | null;
}

/** Terminus's own views (terminals, Split Diff, the agent browser, the
 *  inbox): tools in a group, never notes, whatever file they point at. */
export function isTerminusView(viewType: string): boolean {
  return viewType.startsWith("terminus-");
}

/** Group id → the files its tabs show that it should have as notes, in tab
 *  order. `isVaultFile` filters out paths that aren't (or are no longer)
 *  files in the vault. */
export function notesShownInGroups(tabs: readonly GroupTab[], isVaultFile: (path: string) => boolean): Map<string, string[]> {
  const byGroup = new Map<string, string[]>();
  for (const tab of tabs) {
    if (!tab.groupId || !tab.file || isTerminusView(tab.viewType) || !isVaultFile(tab.file)) continue;
    const list = byGroup.get(tab.groupId) ?? [];
    if (!list.includes(tab.file)) list.push(tab.file);
    byGroup.set(tab.groupId, list);
  }
  return byGroup;
}

/** The tabs to move out of `groupId` when `path` is taken out of it. */
export function tabsShowingNote(tabs: readonly GroupTab[], groupId: string, path: string): string[] {
  return tabs.filter((t) => t.groupId === groupId && t.file === path && !isTerminusView(t.viewType)).map((t) => t.leafId);
}
