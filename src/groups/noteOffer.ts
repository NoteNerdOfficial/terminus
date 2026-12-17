/**
 * The offer to add notes the user just handed Claude (dragged onto its
 * terminal, or picked with `[[`) to the terminal's Terminus group. The act
 * itself says which note is meant, so nothing reads the prompt's wording.
 */

import { covers } from "./groupEntries";

/**
 * Which of the notes just mentioned to offer: not already one of the
 * group's notes, not already offered in this session (asked once per note,
 * whatever the answer), not already waiting in the offer on screen; each
 * once, in the order given.
 */
export function notesToOffer(
  mentioned: readonly string[],
  groupNotes: readonly string[],
  offeredThisSession: ReadonlySet<string>,
  showing: readonly string[] = []
): string[] {
  const out: string[] = [];
  for (const path of mentioned) {
    if (covers(groupNotes, path) || offeredThisSession.has(path) || showing.includes(path) || out.includes(path)) continue;
    out.push(path);
  }
  return out;
}

/** The offer's question: one file by name, several by count. A terminal in
 *  no group is offered a new group, the only way its session can be told. */
export function offerText(names: readonly string[], groupName: string | null): string {
  const what = names.length === 1 ? names[0] : `${names.length} ${noun(names)}`;
  return groupName === null ? `Start a Terminus group with ${what}?` : `Add ${what} to Terminus group “${groupName}”?`;
}

/** What the offer says once taken. */
export function addedText(names: readonly string[], groupName: string): string {
  return `Added ${names.length === 1 ? "" : `${names.length} ${noun(names)} `}to “${groupName}”`;
}

/** Folders' names end in "/" (see groupEntries.entryName). */
function noun(names: readonly string[]): string {
  const folders = names.filter((name) => name.endsWith("/")).length;
  return folders === 0 ? "files" : folders === names.length ? "folders" : "items";
}
