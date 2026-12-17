import { describe, it } from "node:test";
import assert from "node:assert";
import { openedInGroup, recordOpened, type OpenedFile } from "../src/groups/claudeOpened";

const session = (...files: Array<[string, "read" | "edited", number]>): Map<string, OpenedFile> => {
  const list = new Map<string, OpenedFile>();
  for (const [path, kind, at] of files) recordOpened(list, path, kind, at);
  return list;
};
const shape = (files: OpenedFile[]) => files.map((f) => `${f.path}:${f.kind}`);

describe("files Claude opened on its own", () => {
  it("keeps an edit an edit when the file is read again", () => {
    const list = session(["a.md", "read", 1], ["a.md", "edited", 2], ["a.md", "read", 3]);
    assert.deepStrictEqual([...list.values()], [{ path: "a.md", kind: "edited", at: 3 }]);
  });

  it("lists the most recent first", () => {
    const list = session(["old.md", "read", 1], ["new.md", "read", 5], ["mid.md", "edited", 3]);
    assert.deepStrictEqual(shape(openedInGroup([list.values()], [], () => false)), ["new.md:read", "mid.md:edited", "old.md:read"]);
  });

  it("leaves out the group's notes and what the user hid", () => {
    const list = session(["note.md", "read", 1], ["hidden.md", "read", 2], ["other.md", "read", 3]);
    assert.deepStrictEqual(shape(openedInGroup([list.values()], ["note.md"], (p: string) => p === "hidden.md")), ["other.md:read"]);
  });

  it("leaves out a file in a folder that's in the group", () => {
    const list = session(["Specs/a.md", "read", 1], ["other.md", "read", 2]);
    assert.deepStrictEqual(shape(openedInGroup([list.values()], ["Specs/"], () => false)), ["other.md:read"]);
  });

  it("merges the group's sessions, an edit in either winning", () => {
    const one = session(["shared.md", "read", 4]);
    const two = session(["shared.md", "edited", 2], ["solo.md", "read", 3]);
    assert.deepStrictEqual(openedInGroup([one.values(), two.values()], [], () => false), [
      { path: "shared.md", kind: "edited", at: 4 },
      { path: "solo.md", kind: "read", at: 3 },
    ]);
  });
});
