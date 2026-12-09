import { describe, it } from "node:test";
import assert from "node:assert";
import { changedRanges, editHints, hintsMatchNote, isWebSource, prettySelector } from "../src/browser/editTargets";

const PAGE = [
  "<!doctype html>",
  "<html>",
  "<head>",
  "<style>",
  ".hero {",
  "  padding: 24px;",
  "}",
  ".cta, .cta:hover {",
  "  color: white;",
  "}",
  "</style>",
  "</head>",
  "<body>",
  '<section class="hero" id="top">',
  "  <h1>Plan your week</h1>",
  '  <a class="cta primary" href="#go">Get started</a>',
  "</section>",
  "<script>",
  "document.querySelector('.cta').addEventListener('click', () => alert('Welcome aboard'));",
  "</script>",
  "</body>",
  "</html>",
].join("\n");

const edit = (text: string, from: string, to: string): string => {
  assert.ok(text.includes(from), `fixture has ${from}`);
  return text.replace(from, to);
};

describe("where an edit lands: changed lines", () => {
  it("finds each changed stretch in the old file, first ones first", () => {
    const old = "a\nb\nc\nd\ne\n";
    assert.deepEqual(changedRanges(old, "a\nB\nc\nd\nE\n"), [
      { start: 1, end: 2 },
      { start: 4, end: 5 },
    ]);
  });

  it("gives an insertion an empty range where it goes", () => {
    assert.deepEqual(changedRanges("a\nb\n", "a\nnew\nb\n"), [{ start: 1, end: 1 }]);
  });

  it("finds nothing when nothing changed", () => {
    assert.deepEqual(changedRanges("same", "same"), []);
  });

  it("stays quick on a big file rewritten end to end: it runs inside the edit hook", () => {
    const page = (seed: number): string =>
      ["<header>Same top</header>", ...Array.from({ length: 5000 }, (_, i) => `<p class="r${i}">Row ${i} v${seed} ${Math.sin(i * seed).toFixed(6)}</p>`), "<footer>Same end</footer>"].join("\n");
    const started = performance.now();
    const ranges = changedRanges(page(1), page(2));
    assert.ok(performance.now() - started < 400, "well under the seconds a full diff takes");
    // Too slow to diff in full, so it's the stretch between the first and last changed lines.
    assert.deepEqual(ranges, [{ start: 1, end: 5001 }]);
  });
});
describe("where an edit lands: what to look for", () => {
  it("looks for an HTML element's words", () => {
    const [hints] = editHints("/vault/site/index.html", PAGE, edit(PAGE, "Plan your week", "Plan your month"));
    assert.deepEqual(hints?.texts, ["plan your week"]);
  });

  it("names a changed tag's id and classes", () => {
    const [hints] = editHints("/vault/site/index.html", PAGE, edit(PAGE, 'class="cta primary"', 'class="cta secondary"'));
    assert.ok(hints?.selectors.includes('[class~="cta"][class~="primary"]'));
    assert.ok(hints?.texts.includes("get started"));
  });

  it("names the rule a style change is inside, in a <style> element", () => {
    const [hints] = editHints("/vault/site/index.html", PAGE, edit(PAGE, "padding: 24px;", "padding: 32px;"));
    assert.deepEqual(hints?.selectors, [".hero"]);
    assert.deepEqual(hints?.texts, []);
  });

  it("drops hover and the like, which the page isn't in when searched", () => {
    const [hints] = editHints("/vault/site/index.html", PAGE, edit(PAGE, "color: white;", "color: black;"));
    assert.deepEqual(hints?.selectors, [".cta"]);
  });

  it("reads a script's selectors and words, not its code", () => {
    const [hints] = editHints("/vault/site/index.html", PAGE, edit(PAGE, "Welcome aboard", "Welcome!"));
    assert.ok(hints?.selectors.includes(".cta"));
    assert.ok(hints?.texts.includes("welcome aboard"));
    assert.ok(!hints?.texts.some((t) => t.includes("addeventlistener")));
  });

  it("points an insertion at the lines beside it", () => {
    const [hints] = editHints("/vault/site/index.html", PAGE, edit(PAGE, "  <h1>Plan your week</h1>\n", "  <h1>Plan your week</h1>\n  <p>New line</p>\n"));
    assert.ok(hints?.texts.includes("plan your week"));
  });

  it("names the rules a stylesheet change touches", () => {
    const css = ".card {\n  color: red;\n}\n\n@media (max-width: 600px) {\n  .card .title,\n  .card a:focus-visible {\n    font-size: 12px;\n  }\n}\n";
    const [hints] = editHints("/vault/site/style.css", css, css.replace("12px", "14px"));
    assert.deepEqual(hints?.selectors, [".card .title", ".card a"]);
  });

  it("ignores whole-page rules, which name no part of it", () => {
    const css = ":root {\n  --accent: red;\n}\n";
    assert.deepEqual(editHints("/vault/site/style.css", css, css.replace("red", "blue")), []);
  });

  it("reads a note's words without its Markdown", () => {
    const md = "---\ntags: [plan]\n---\n# The **big** plan\n\n- [ ] Call [[People/Sam|Sam]] about the [budget](https://example.com)\n";
    const [hints] = editHints("/vault/notes/plan.md", md, md.replace("Call", "Email"));
    assert.deepEqual(hints?.texts, ["call sam about the budget"]);
    const [heading] = editHints("/vault/notes/plan.md", md, md.replace("big", "huge"));
    assert.deepEqual(heading?.texts, ["the big plan"]);
  });

  it("leaves frontmatter alone: it isn't on the page", () => {
    const md = "---\ntitle: Plan\n---\nBody text here\n";
    assert.deepEqual(editHints("/vault/notes/plan.md", md, md.replace("title: Plan", "title: Plans")), []);
  });

  it("reads a component's markup and its strings", () => {
    const tsx = 'export function Hero() {\n  return (\n    <section className="hero">\n      <h1>Ship it today</h1>\n    </section>\n  );\n}\n';
    const [hints] = editHints("/repo/src/Hero.tsx", tsx, tsx.replace("today", "now"));
    assert.deepEqual(hints?.texts, ["ship it today"]);
  });

  it("knows which files can change a page", () => {
    assert.equal(isWebSource("/repo/src/App.tsx"), true);
    assert.equal(isWebSource("/repo/styles/site.scss"), true);
    assert.equal(isWebSource("/repo/package.json"), false);
    assert.deepEqual(editHints("/repo/package.json", "{}", '{"a":1}'), []);
  });
});

describe("where an edit lands: review comments", () => {
  const element = { selector: "main > h1", text: "Plan your week", name: "Plan your week" };

  it("matches an edit to the comment on the element it changes", () => {
    assert.equal(hintsMatchNote({ texts: ["plan your week"], selectors: [] }, element), true);
    assert.equal(hintsMatchNote({ texts: [], selectors: ["main > h1"] }, element), true);
  });

  it("doesn't match an edit elsewhere", () => {
    assert.equal(hintsMatchNote({ texts: ["get started"], selectors: [".cta"] }, element), false);
  });
});

describe("where an edit lands: labels", () => {
  it("says a found selector the way a person writes it", () => {
    assert.equal(prettySelector('[id="top"]'), "#top");
    assert.equal(prettySelector('[class~="cta"][class~="primary"]'), ".cta.primary");
    assert.equal(prettySelector(".card .title"), ".card .title");
  });
});
