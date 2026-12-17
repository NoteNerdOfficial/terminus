import { describe, it } from "node:test";
import assert from "node:assert";
import { GroupStore, resolveGroupsData } from "../src/state/GroupStore";
import { composeIgnoredContext, composeIgnoredDelta, ignoredReadDenial } from "../src/groups/groupNotesContext";
import { covers, entryName, folderEntry, isIgnored } from "../src/groups/groupEntries";

/**
 * A Terminus group can also list files its Claude sessions are to ignore:
 * kept by vault path beside the group's files, never in both, and told to
 * each session the way the group's files are.
 */

function storeWith(groups: unknown[] = []): { store: GroupStore; saves: () => number } {
  let saves = 0;
  const store = new GroupStore(resolveGroupsData({ groups }), async () => void saves++, ["#8b5cf6"]);
  return { store, saves: () => saves };
}

const savedGroup = (extra: Record<string, unknown>) => ({ id: "g1", name: "Launch", color: "#8b5cf6", ...extra });
const asIs = (p: string) => p;

describe("ignored files in saved data", () => {
  it("gives a group from before ignoring none, and a new group none", () => {
    assert.deepStrictEqual(storeWith([savedGroup({})]).store.ignoredOf("g1"), []);
    assert.deepStrictEqual(storeWith().store.create().ignored, []);
  });

  it("keeps strings only, each once, and never a file the group also uses", () => {
    const { store } = storeWith([savedGroup({ notes: ["a.md"], ignored: ["DESIGN.md", 3, "a.md", "DESIGN.md", ""] })]);
    assert.deepStrictEqual(store.ignoredOf("g1"), ["DESIGN.md"]);
  });
});

describe("ignoring a file", () => {
  it("takes it out of the group's files, unlinking the main note, and saves once", () => {
    const { store, saves } = storeWith([savedGroup({ note: "a.md", notes: ["a.md", "b.md"] })]);
    assert.deepStrictEqual(store.ignore("g1", ["a.md", "DESIGN.md", "a.md"]), ["a.md", "DESIGN.md"]);
    assert.deepStrictEqual(store.notesOf("g1"), ["b.md"]);
    assert.strictEqual(store.get("g1")!.note, null);
    assert.deepStrictEqual(store.ignoredOf("g1"), ["a.md", "DESIGN.md"]);
    assert.strictEqual(saves(), 1);
  });

  it("doesn't save when the file is already ignored", () => {
    const { store, saves } = storeWith([savedGroup({ ignored: ["DESIGN.md"] })]);
    assert.deepStrictEqual(store.ignore("g1", ["DESIGN.md"]), []);
    assert.strictEqual(saves(), 0);
  });

  it("stops when the file is added to the group or made its main note", () => {
    const { store } = storeWith([savedGroup({ ignored: ["a.md", "b.md"] })]);
    store.addNotes("g1", ["a.md"]);
    store.setNote("g1", "b.md");
    assert.deepStrictEqual(store.ignoredOf("g1"), []);
  });

  it("stopping lets it back in without making it one of the group's files", () => {
    const { store } = storeWith([savedGroup({ ignored: ["DESIGN.md"] })]);
    assert.strictEqual(store.unignore("g1", "DESIGN.md"), true);
    assert.strictEqual(store.unignore("g1", "DESIGN.md"), false);
    assert.deepStrictEqual(store.ignoredOf("g1"), []);
    assert.deepStrictEqual(store.notesOf("g1"), []);
  });

  it("follows a rename and drops a deleted file", () => {
    const { store } = storeWith([savedGroup({ ignored: ["Specs/DESIGN.md", "old.md"] })]);
    store.noteMoved("Specs", "Design");
    store.noteMoved("old.md", null);
    assert.deepStrictEqual(store.ignoredOf("g1"), ["Design/DESIGN.md"]);
  });
});

describe("what a session is told about ignored files", () => {
  it("lists them at its start, and nothing when there are none", () => {
    const lines = composeIgnoredContext(["DESIGN.md", "Old/spec.md"], asIs)!.split("\n");
    assert.match(lines[0]!, /ignore these files/);
    assert.deepStrictEqual(lines.slice(1), ["- DESIGN.md", "- Old/spec.md"]);
    assert.strictEqual(composeIgnoredContext([], asIs), null);
  });

  it("says with a message which were added and which let back in", () => {
    const lines = composeIgnoredDelta(["old.md"], ["DESIGN.md"], asIs)!.split("\n");
    assert.match(lines[1]!, /^\+ DESIGN\.md \(ignore it/);
    assert.match(lines[2]!, /^- old\.md \(no longer ignored/);
    assert.strictEqual(composeIgnoredDelta(["a.md"], ["a.md"], asIs), null);
  });
});

describe("refusing a read of an ignored file", () => {
  it("refuses it as Claude Code's PreToolUse decision, saying why", () => {
    const answer = JSON.parse(ignoredReadDenial("Specs/DESIGN.md", [], ["Specs/DESIGN.md"], (p) => `../${p}`)!);
    assert.strictEqual(answer.hookSpecificOutput.hookEventName, "PreToolUse");
    assert.strictEqual(answer.hookSpecificOutput.permissionDecision, "deny");
    assert.match(answer.hookSpecificOutput.permissionDecisionReason, /ignore \.\.\/Specs\/DESIGN\.md/);
  });

  it("lets any other file through, and one outside the vault", () => {
    assert.strictEqual(ignoredReadDenial("Specs/plan.md", [], ["Specs/DESIGN.md"], asIs), null);
    assert.strictEqual(ignoredReadDenial(null, [], ["Specs/DESIGN.md"], asIs), null);
  });
});

describe("folders", () => {
  it("are kept with a trailing slash, and never the vault root", () => {
    assert.strictEqual(folderEntry("Specs/Old"), "Specs/Old/");
    assert.strictEqual(folderEntry("Specs/"), "Specs/");
    assert.strictEqual(folderEntry("/"), null);
    assert.strictEqual(entryName("Specs/Old/"), "Old/");
    assert.strictEqual(entryName("Specs/plan.md"), "plan");
  });

  it("take in everything under them, and only that", () => {
    assert.strictEqual(covers(["Specs/"], "Specs/Deep/a.md"), true);
    assert.strictEqual(covers(["Specs/"], "Specsheet.md"), false);
    assert.strictEqual(covers(["a.md"], "a.md"), true);
  });

  it("let the closer entry decide whether a file is ignored", () => {
    // A file added on its own inside an ignored folder is used.
    assert.strictEqual(isIgnored("Archive/keep.md", ["Archive/keep.md"], ["Archive/"]), false);
    assert.strictEqual(isIgnored("Archive/old.md", ["Archive/keep.md"], ["Archive/"]), true);
    // A file ignored on its own inside a folder in the group stays ignored.
    assert.strictEqual(isIgnored("Specs/DESIGN.md", ["Specs/"], ["Specs/DESIGN.md"]), true);
    assert.strictEqual(isIgnored("Specs/plan.md", ["Specs/"], ["Specs/DESIGN.md"]), false);
  });

  it("follow a rename and go with a delete, in both lists", () => {
    const { store } = storeWith([savedGroup({ notes: ["Specs/"], ignored: ["Old/"] })]);
    store.noteMoved("Specs", "Design");
    store.noteMoved("Old", null);
    assert.deepStrictEqual(store.notesOf("g1"), ["Design/"]);
    assert.deepStrictEqual(store.ignoredOf("g1"), []);
  });

  it("are told to Claude as folders", () => {
    assert.deepStrictEqual(composeIgnoredContext(["Old/"], asIs)!.split("\n").slice(1), ["- Old/ (a folder: everything in it)"]);
    const delta = composeIgnoredDelta([], ["Old/"], asIs)!.split("\n")[1]!;
    assert.match(delta, /^\+ Old\/ \(a folder: ignore everything in it; don't read its files/);
  });

  it("refuse a read of a file in an ignored folder, naming the folder", () => {
    const answer = JSON.parse(ignoredReadDenial("Old/spec.md", [], ["Old/"], asIs)!);
    assert.match(answer.hookSpecificOutput.permissionDecisionReason, /ignore Old\/spec\.md, which is in Old\/ \(listed/);
    assert.strictEqual(ignoredReadDenial("Old/keep.md", ["Old/keep.md"], ["Old/"], asIs), null);
  });
});
