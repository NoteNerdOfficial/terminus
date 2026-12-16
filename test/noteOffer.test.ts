import { describe, it } from "node:test";
import assert from "node:assert";
import { notesToOffer, offerText } from "../src/groups/noteOffer";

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

  it("names one note and counts several", () => {
    assert.strictEqual(offerText(["tools"], "Website refresh"), "Add tools to Terminus group “Website refresh”?");
    assert.strictEqual(offerText(["a", "b", "c"], "Launch"), "Add 3 notes to Terminus group “Launch”?");
  });
});
