import { describe, it } from "node:test";
import assert from "node:assert";
import { GroupStore, resolveGroupsData } from "../src/state/GroupStore";
import {
  composeNotesContext,
  composeNotesDelta,
  joinContext,
  MAX_LISTED_NOTES,
  notePathDisplay,
  pendingNoteChanges,
  startPrompt,
} from "../src/groups/groupNotesContext";
import { notesShownInGroups, tabsShowingNote, type GroupTab } from "../src/groups/groupTabNotes";

/**
 * A Terminus group's notes are what its Claude sessions are told the user
 * is working on. The store holds them by vault path; the context module
 * turns them into what the SessionStart and UserPromptSubmit hooks print.
 */

function storeWith(groups: unknown[] = []): { store: GroupStore; saves: () => number } {
  let saves = 0;
  const store = new GroupStore(resolveGroupsData({ groups }), async () => void saves++, ["#8b5cf6"]);
  return { store, saves: () => saves };
}

const savedGroup = (extra: Record<string, unknown>) => ({ id: "g1", name: "Launch", color: "#8b5cf6", ...extra });
const asIs = (p: string) => p;

describe("group notes in saved data", () => {
  it("gives a group from before notes its linked note as its only note", () => {
    const { store } = storeWith([savedGroup({ note: "Projects/Launch plan.md" })]);
    assert.deepStrictEqual(store.notesOf("g1"), ["Projects/Launch plan.md"]);
  });

  it("gives a group with no linked note no notes", () => {
    const { store } = storeWith([savedGroup({})]);
    assert.deepStrictEqual(store.notesOf("g1"), []);
  });

  it("keeps strings only, each once, with the main note first", () => {
    const { store } = storeWith([savedGroup({ note: "b.md", notes: ["a.md", 7, "b.md", "a.md", "", "c.md"] })]);
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md", "a.md", "c.md"]);
  });

  it("starts a new group with no notes", () => {
    const { store } = storeWith();
    assert.deepStrictEqual(store.create().notes, []);
  });
});

describe("adding and removing a group's notes", () => {
  it("adds only notes the group doesn't have, in order, and saves once", () => {
    const { store, saves } = storeWith([savedGroup({ notes: ["a.md"] })]);
    const added = store.addNotes("g1", ["b.md", "a.md", "c.md", "b.md"]);
    assert.deepStrictEqual(added, ["b.md", "c.md"]);
    assert.deepStrictEqual(store.notesOf("g1"), ["a.md", "b.md", "c.md"]);
    assert.strictEqual(saves(), 1);
  });

  it("doesn't save when there's nothing new", () => {
    const { store, saves } = storeWith([savedGroup({ notes: ["a.md"] })]);
    assert.deepStrictEqual(store.addNotes("g1", ["a.md"]), []);
    assert.strictEqual(saves(), 0);
  });

  it("removing the main note unlinks it and keeps the group's name", () => {
    const { store } = storeWith([savedGroup({ note: "a.md", notes: ["a.md", "b.md"] })]);
    assert.strictEqual(store.removeNote("g1", "a.md"), true);
    assert.strictEqual(store.get("g1")!.note, null);
    assert.strictEqual(store.get("g1")!.name, "Launch");
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md"]);
  });

  it("reports a note that wasn't there as not removed", () => {
    const { store } = storeWith([savedGroup({ notes: ["a.md"] })]);
    assert.strictEqual(store.removeNote("g1", "z.md"), false);
  });

  it("linking a main note adds it at the front; unlinking keeps it as a note", () => {
    const { store } = storeWith([savedGroup({ notes: ["a.md", "b.md"] })]);
    store.setNote("g1", "b.md");
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md", "a.md"]);
    store.setNote("g1", null);
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md", "a.md"]);
  });

  it("finds every group a note is in", () => {
    const { store } = storeWith([savedGroup({ notes: ["a.md"] }), { id: "g2", name: "Other", color: "#fff", notes: ["a.md", "b.md"] }]);
    assert.deepStrictEqual(store.groupsWithNote("a.md").map((g) => g.id), ["g1", "g2"]);
    assert.deepStrictEqual(store.groupsWithNote("b.md").map((g) => g.id), ["g2"]);
  });
});

describe("group notes follow the vault", () => {
  it("follows a renamed note, the main note included", () => {
    const { store } = storeWith([savedGroup({ note: "a.md", notes: ["a.md", "b.md"] })]);
    store.noteMoved("a.md", "Archive/a.md");
    assert.strictEqual(store.get("g1")!.note, "Archive/a.md");
    assert.deepStrictEqual(store.notesOf("g1"), ["Archive/a.md", "b.md"]);
  });

  it("follows a renamed folder to every note under it, and only those", () => {
    const { store } = storeWith([savedGroup({ notes: ["Specs/a.md", "Specs/Deep/b.md", "Specsheet.md"] })]);
    store.noteMoved("Specs", "Design");
    assert.deepStrictEqual(store.notesOf("g1"), ["Design/a.md", "Design/Deep/b.md", "Specsheet.md"]);
  });

  it("drops a deleted note, and everything in a deleted folder", () => {
    const { store } = storeWith([savedGroup({ note: "Specs/a.md", notes: ["Specs/a.md", "b.md", "Specs/c.md"] })]);
    store.noteMoved("Specs", null);
    assert.strictEqual(store.get("g1")!.note, null);
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md"]);
  });

  it("merges a note renamed onto one the group already has", () => {
    const { store } = storeWith([savedGroup({ notes: ["a.md", "b.md"] })]);
    store.noteMoved("a.md", "b.md");
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md"]);
  });

  it("doesn't save for a rename that touches no group", () => {
    const { store, saves } = storeWith([savedGroup({ notes: ["a.md"] })]);
    store.noteMoved("z.md", "y.md");
    assert.strictEqual(saves(), 0);
  });
});

describe("what a session is told at its start", () => {
  it("lists every note, one per line", () => {
    const text = composeNotesContext(["Projects/Launch plan.md", "Research/Pricing.md"], asIs)!;
    const lines = text.split("\n");
    assert.match(lines[0]!, /Terminus group/);
    assert.deepStrictEqual(lines.slice(1), ["- Projects/Launch plan.md", "- Research/Pricing.md"]);
  });

  it("says nothing for a group with no notes", () => {
    assert.strictEqual(composeNotesContext([], asIs), null);
  });

  it("cuts a long list and points at the sidebar for the rest", () => {
    const notes = Array.from({ length: MAX_LISTED_NOTES + 3 }, (_, i) => `n${i}.md`);
    const lines = composeNotesContext(notes, asIs)!.split("\n");
    assert.strictEqual(lines.length, 1 + MAX_LISTED_NOTES + 1);
    assert.match(lines[lines.length - 1]!, /and 3 more/);
  });
});

describe("what a session is told with a message", () => {
  it("lists what was added and removed since it was last told", () => {
    const text = composeNotesDelta(["a.md", "b.md"], ["a.md", "c.md"], asIs)!;
    assert.deepStrictEqual(text.split("\n").slice(1), ["+ c.md", "- b.md (no longer part of the work)"]);
  });

  it("says nothing when the notes haven't changed, whatever their order", () => {
    assert.strictEqual(composeNotesDelta(["a.md", "b.md"], ["b.md", "a.md"], asIs), null);
  });
});

describe("changes some session hasn't heard yet", () => {
  it("marks a note as adding until every session has been told", () => {
    const pending = pendingNoteChanges(["a.md", "b.md"], [["a.md", "b.md"], ["a.md"]]);
    assert.deepStrictEqual(pending, { adding: ["b.md"], removing: [] });
  });

  it("marks a note as removing while any session still has it", () => {
    const pending = pendingNoteChanges(["a.md"], [["a.md"], ["a.md", "gone.md"]]);
    assert.deepStrictEqual(pending, { adding: [], removing: ["gone.md"] });
  });

  it("has nothing pending without running sessions", () => {
    assert.deepStrictEqual(pendingNoteChanges(["a.md"], []), { adding: [], removing: [] });
  });
});

describe("how a note's path is shown to Claude", () => {
  it("is the vault path for a session started at the vault", () => {
    assert.strictEqual(notePathDisplay("/vault", "/vault")("Specs/a.md"), "Specs/a.md");
    assert.strictEqual(notePathDisplay("/vault/", null)("Specs/a.md"), "Specs/a.md");
  });

  it("is relative to a session started in a folder of the vault", () => {
    assert.strictEqual(notePathDisplay("/vault", "/vault/Specs")("Specs/a.md"), "a.md");
  });

  it("is absolute for a note outside the session's folder", () => {
    assert.strictEqual(notePathDisplay("/vault", "/vault/Specs")("Research/b.md"), "/vault/Research/b.md");
    assert.strictEqual(notePathDisplay("/vault", "/Users/me/code")("a.md"), "/vault/a.md");
  });

  it("doesn't mistake a sibling folder sharing a prefix for the session's", () => {
    assert.strictEqual(notePathDisplay("/vault", "/vault/Spec")("Specs/a.md"), "/vault/Specs/a.md");
  });
});

describe("joining hook output", () => {
  it("keeps the parts that say something, a blank line apart", () => {
    assert.strictEqual(joinContext("one", null, "  ", undefined, "two"), "one\n\ntwo");
  });

  it("is null when nothing does", () => {
    assert.strictEqual(joinContext(null, ""), null);
  });
});

describe("a group's tabs and its notes", () => {
  const tab = (leafId: string, groupId: string | null, file: string | null, viewType = "markdown"): GroupTab => ({ leafId, groupId, file, viewType });
  const inVault = (p: string) => !p.startsWith("gone/");

  it("makes each file a group's tabs show one of its notes, in tab order, once", () => {
    const shown = notesShownInGroups([tab("1", "g1", "b.md"), tab("2", "g1", "a.md"), tab("3", "g1", "b.md"), tab("4", "g2", "c.pdf", "pdf")], inVault);
    assert.deepStrictEqual(Object.fromEntries(shown), { g1: ["b.md", "a.md"], g2: ["c.pdf"] });
  });

  it("leaves out tabs in no group, empty tabs and files no longer in the vault", () => {
    const shown = notesShownInGroups([tab("1", null, "a.md"), tab("2", "g1", null, "empty"), tab("3", "g1", "gone/x.md")], inVault);
    assert.strictEqual(shown.size, 0);
  });

  it("never counts Terminus's own views as notes, whatever file they point at", () => {
    const shown = notesShownInGroups([tab("1", "g1", "page.html", "terminus-agent-browser"), tab("2", "g1", "a.md", "terminus-diff-split")], inVault);
    assert.strictEqual(shown.size, 0);
  });

  it("finds the group's tabs showing a note being taken out, and only those", () => {
    const tabs = [tab("1", "g1", "a.md"), tab("2", "g2", "a.md"), tab("3", "g1", "b.md"), tab("4", "g1", "a.md"), tab("5", "g1", "a.md", "terminus-diff-split")];
    assert.deepStrictEqual(tabsShowingNote(tabs, "g1", "a.md"), ["1", "4"]);
  });
});

describe("the first prompt when starting Claude on notes", () => {
  it("just names the work when the notes reach Claude as context", () => {
    assert.strictEqual(startPrompt(["Projects/Launch plan.md"], true), "Let's work on Launch plan.");
    assert.strictEqual(startPrompt(["a.md", "Specs/b.md", "c.pdf"], true), "Let's work on a, b and c.pdf.");
  });

  it("keeps a long selection short", () => {
    assert.strictEqual(startPrompt(["a.md", "b.md", "c.md", "d.md", "e.md"], true), "Let's work on a, b and 3 more files.");
  });

  it("names the files to read when the notes aren't told to Claude", () => {
    assert.strictEqual(startPrompt(["Projects/a.md"], false), "Read Projects/a.md and let's work on it.");
    assert.strictEqual(startPrompt(["a.md", "b.md"], false), "Read a.md and b.md and let's work on them.");
  });
});
