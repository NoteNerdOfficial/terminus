import { describe, it } from "node:test";
import assert from "node:assert";
import { addedText, notesToOffer, offerText } from "../src/groups/noteOffer";

describe("offering to add a note handed to Claude", () => {
  it("offers a note that isn't in the group yet", () => {
    assert.deepStrictEqual(notesToOffer(["a.md"], [], new Set()), ["a.md"]);
  });

  it("leaves out the group's notes", () => {
    assert.deepStrictEqual(notesToOffer(["a.md", "b.md"], ["a.md"], new Set()), ["b.md"]);
  });

  it("asks once per note in a session, whatever the answer was", () => {
    assert.deepStrictEqual(notesToOffer(["a.md", "b.md"], [], new Set(["a.md"])), ["b.md"]);
  });

  it("doesn't repeat a note already in the offer on screen, or one given twice", () => {
    assert.deepStrictEqual(notesToOffer(["a.md", "b.md", "b.md"], [], new Set(), ["a.md"]), ["b.md"]);
  });

  it("names one file and counts several", () => {
    assert.strictEqual(offerText(["tools"], "Website refresh"), "Add tools to Terminus group “Website refresh”?");
    assert.strictEqual(offerText(["a", "b", "c"], "Launch"), "Add 3 files to Terminus group “Launch”?");
  });

  it("offers a terminal in no group a new group", () => {
    assert.strictEqual(offerText(["tools"], null), "Start a Terminus group with tools?");
    assert.strictEqual(offerText(["a", "b"], null), "Start a Terminus group with 2 files?");
  });

  it("says where the files went", () => {
    assert.strictEqual(addedText(["a"], "Launch"), "Added to “Launch”");
    assert.strictEqual(addedText(["a", "b"], "Launch"), "Added 2 files to “Launch”");
    assert.strictEqual(addedText(["Specs/", "Old/"], "Launch"), "Added 2 folders to “Launch”");
  });

  it("counts folders, and a mix as items", () => {
    assert.strictEqual(offerText(["Specs/"], "Launch"), "Add Specs/ to Terminus group “Launch”?");
    assert.strictEqual(offerText(["Specs/", "plan"], "Launch"), "Add 2 items to Terminus group “Launch”?");
  });

  it("doesn't offer a file whose folder is already in the group", () => {
    assert.deepStrictEqual(notesToOffer(["Specs/a.md", "b.md"], ["Specs/"], new Set()), ["b.md"]);
  });
});
