/**
 * The offer to add notes the user just handed Claude (dragged onto its
 * terminal, or picked with `[[`) to the terminal's Terminus group. The act
 * itself says which note is meant, so nothing reads the prompt's wording.
 */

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
    if (groupNotes.includes(path) || offeredThisSession.has(path) || showing.includes(path) || out.includes(path)) continue;
    out.push(path);
  }
  return out;
}

/** The offer's question: one note by name, several by count. */
export function offerText(names: readonly string[], groupName: string): string {
  const what = names.length === 1 ? names[0] : `${names.length} notes`;
  return `Add ${what} to Terminus group “${groupName}”?`;
}
