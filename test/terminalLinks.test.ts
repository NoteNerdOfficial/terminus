import { describe, it } from "node:test";
import assert from "node:assert";
import { fileUrlToPath, findLinkTargets, LinkResolverDeps, LinkTarget } from "../src/terminal/linkTargets";

const VAULT = "/Users/me/vault";

const VAULT_FILES = [
  "Inbox.md",
  "Acme Notes/Meeting notes.md",
  "Acme Notes/Roadmap.md",
  "Projects/Q3 plan.md",
  "Projects/build.json",
  "Projects/build.js",
  "Café.md",
  "🚀 Launch.md",
  "Attachments/diagram.png",
];

/** Files outside the vault that exist on disk. */
const OTHER_FILES = ["/Users/me/project/src/index.ts", "/Users/me/notes.txt"];

function deps(cwd: string | null = VAULT, overrides: Partial<LinkResolverDeps> = {}): LinkResolverDeps {
  const onDisk = new Set([...VAULT_FILES.map((p) => `${VAULT}/${p}`), ...OTHER_FILES]);
  return {
    cwd,
    vaultRoot: VAULT,
    home: "/Users/me",
    exists: (absolute) => onDisk.has(absolute),
    isVaultFile: (vaultPath) => VAULT_FILES.includes(vaultPath),
    resolveWikilink: (linkpath) =>
      VAULT_FILES.find((p) => p === linkpath || p === `${linkpath}.md` || p.endsWith(`/${linkpath}.md`)) ?? null,
    ...overrides,
  };
}

/** Each link as the text it covers and the file or URL it opens. */
function links(text: string, d = deps()): Array<[string, string]> {
  return findLinkTargets(text, d).map((t: LinkTarget) => [
    t.text,
    t.kind === "url" ? t.href : t.absolute + (t.line ? `:${t.line}` : "") + (t.subpath ?? ""),
  ]);
}

describe("terminal links: paths Claude prints", () => {
  it("links a vault-relative path in a tool header", () => {
    assert.deepEqual(links("⏺ Read(Inbox.md)"), [["Inbox.md", `${VAULT}/Inbox.md`]]);
  });

  it("links a path with spaces in it, as a whole", () => {
    assert.deepEqual(links("⏺ Write(Acme Notes/Meeting notes.md)"), [
      ["Acme Notes/Meeting notes.md", `${VAULT}/Acme Notes/Meeting notes.md`],
    ]);
    assert.deepEqual(links("  ⎿  Wrote 12 lines to Projects/Q3 plan.md"), [
      ["Projects/Q3 plan.md", `${VAULT}/Projects/Q3 plan.md`],
    ]);
  });

  it("links an absolute path with spaces", () => {
    assert.deepEqual(links("Saved to /Users/me/vault/Acme Notes/Roadmap.md."), [
      ["/Users/me/vault/Acme Notes/Roadmap.md", `${VAULT}/Acme Notes/Roadmap.md`],
    ]);
  });

  it("keeps the line number", () => {
    assert.deepEqual(links("see Projects/Q3 plan.md:42 for that"), [
      ["Projects/Q3 plan.md:42", `${VAULT}/Projects/Q3 plan.md:42`],
    ]);
  });

  it("falls back to the vault root when the shell is in a subfolder", () => {
    assert.deepEqual(links("Updated Acme Notes/Roadmap.md", deps(`${VAULT}/Projects`)), [
      ["Acme Notes/Roadmap.md", `${VAULT}/Acme Notes/Roadmap.md`],
    ]);
  });

  it("prefers the shell's folder over the vault root", () => {
    assert.deepEqual(links("edited build.json", deps(`${VAULT}/Projects`)), [
      ["build.json", `${VAULT}/Projects/build.json`],
    ]);
  });

  it("doesn't take x.js out of x.json", () => {
    assert.deepEqual(links("Projects/build.json"), [["Projects/build.json", `${VAULT}/Projects/build.json`]]);
  });

  it("drops the @ of a file mention", () => {
    assert.deepEqual(links("Looking at @Inbox.md now"), [["Inbox.md", `${VAULT}/Inbox.md`]]);
  });

  it("links names with accents and emoji", () => {
    assert.deepEqual(links("Created Café.md and 🚀 Launch.md"), [
      ["Café.md", `${VAULT}/Café.md`],
      ["🚀 Launch.md", `${VAULT}/🚀 Launch.md`],
    ]);
  });

  it("decodes a percent-encoded path", () => {
    assert.deepEqual(links("Projects/Q3%20plan.md"), [["Projects/Q3%20plan.md", `${VAULT}/Projects/Q3 plan.md`]]);
  });

  it("still links an existing file outside the vault", () => {
    assert.deepEqual(links("error in /Users/me/project/src/index.ts:7"), [
      ["/Users/me/project/src/index.ts:7", "/Users/me/project/src/index.ts:7"],
    ]);
    assert.deepEqual(links("wrote ~/notes.txt"), [["~/notes.txt", "/Users/me/notes.txt"]]);
  });
});

describe("terminal links: only real files", () => {
  it("leaves a path that names no file alone", () => {
    assert.deepEqual(links("Created Drafts/Missing note.md"), []);
  });

  it("doesn't grow a path over words that make no file", () => {
    assert.deepEqual(links("I moved Inbox.md"), [["Inbox.md", `${VAULT}/Inbox.md`]]);
  });

  it("only grows over spaces into vault files", () => {
    // On disk but outside the vault index: a spaced guess must not reach it.
    const d = deps(VAULT, { exists: () => true, isVaultFile: () => false });
    assert.deepEqual(links("Read Some Folder/thing.md", d), [["Folder/thing.md", `${VAULT}/Folder/thing.md`]]);
  });

  it("ignores prose that only looks like a file", () => {
    assert.deepEqual(links("e.g. version 1.0.24 is out."), []);
  });
});

describe("terminal links: wikilinks and markdown links", () => {
  it("links a wikilink that resolves", () => {
    assert.deepEqual(links("See [[Roadmap]] and [[Nowhere]]."), [
      ["[[Roadmap]]", `${VAULT}/Acme Notes/Roadmap.md`],
    ]);
  });

  it("keeps a wikilink's heading and ignores its alias", () => {
    assert.deepEqual(links("[[Q3 plan#Budget|the plan]]"), [
      ["[[Q3 plan#Budget|the plan]]", `${VAULT}/Projects/Q3 plan.md#Budget`],
    ]);
  });

  it("links an embed's target", () => {
    assert.deepEqual(links("![[Attachments/diagram.png]]"), [
      ["[[Attachments/diagram.png]]", `${VAULT}/Attachments/diagram.png`],
    ]);
  });

  it("links a markdown link's target, spaces and all", () => {
    assert.deepEqual(links("[the plan](Projects/Q3 plan.md)"), [
      ["Projects/Q3 plan.md", `${VAULT}/Projects/Q3 plan.md`],
    ]);
    assert.deepEqual(links("[the plan](<Projects/Q3 plan.md#Budget>)"), [
      ["<Projects/Q3 plan.md#Budget>", `${VAULT}/Projects/Q3 plan.md#Budget`],
    ]);
    assert.deepEqual(links("[the plan](Projects/Q3%20plan.md)"), [
      ["Projects/Q3%20plan.md", `${VAULT}/Projects/Q3 plan.md`],
    ]);
  });
});

describe("terminal links: URLs", () => {
  it("keeps a path inside a URL part of the URL", () => {
    assert.deepEqual(links("https://example.com/Inbox.md"), [
      ["https://example.com/Inbox.md", "https://example.com/Inbox.md"],
    ]);
  });

  it("links a file:// URL to a real file", () => {
    assert.deepEqual(links("open file:///Users/me/vault/Projects/Q3%20plan.md"), [
      ["file:///Users/me/vault/Projects/Q3%20plan.md", `${VAULT}/Projects/Q3 plan.md`],
    ]);
    assert.deepEqual(links("file:///Users/me/vault/gone.md"), []);
  });

  it("reads file URLs, and refuses other schemes", () => {
    assert.equal(fileUrlToPath("file:///Users/me/a%20b.md"), "/Users/me/a b.md");
    assert.equal(fileUrlToPath("file://localhost/vault/x.md"), "/vault/x.md");
    assert.equal(fileUrlToPath("file://otherhost/vault/x.md"), null);
    assert.equal(fileUrlToPath("javascript:alert(1)"), null);
  });
});
