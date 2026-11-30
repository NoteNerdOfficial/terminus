import { deleteFileIfExists, makeDirRecursive, pathJoin, readTextFileIfExists, writeTextFile } from "terminus-node-bridge";

/** Marks the skill file as Terminus's own, so turning agent control off
 *  removes only a file Terminus wrote, never one the user replaced. */
const MARKER = "<!-- Written by the Terminus plugin. Turning off agent control removes this file. -->";

/** Taught to Claude through `.claude/skills/terminus/SKILL.md` in the vault
 *  while agent control is on; the browser section only while agents may use
 *  the browser too. */
export function skillMarkdown(browser: boolean, proactive = false, maxHelpers = 4): string {
  return SKILL_MD.replace("{{DESCRIPTION_BROWSER}}", browser ? DESCRIPTION_BROWSER : "")
    .replace("{{DESCRIPTION_PROACTIVE}}", proactive ? DESCRIPTION_PROACTIVE : "")
    .replace("{{HELPERS}}", proactive ? HELPERS_PROACTIVE : HELPERS_ASKED)
    .replace("{{PROACTIVE}}\n", proactive ? PROACTIVE_SECTION.replace("{{MAX_HELPERS}}", helperCount(maxHelpers)).replace("{{BROWSER_FIT}}", browser ? BROWSER_FIT : "") : "")
    .replace("{{BROWSER}}\n", browser ? BROWSER_SECTION : "");
}

const HELPERS_ASKED = "Never message a session in a loop, and don't start more than one or two helpers for a task.";
const HELPERS_PROACTIVE = "Never message a session in a loop. How many helpers to start is covered under \"Delegating on your own\" below.";

const BROWSER_FIT = "- Checking UI work in the browser (clicking through a prototype) while you keep building: the user watches the helper test it in the pane beside you.\n";

const DESCRIPTION_PROACTIVE = " The user has allowed delegating without being asked: also use it when a task suits a helper session (a long separate job, heavy reading, a fresh-eyes review, or several unrelated tasks).";

/** The skill's guidance while the user lets agents delegate unasked. Kept
 *  in step with SESSION_START_PROACTIVE, the short form every session gets. */
const PROACTIVE_SECTION = `## Delegating on your own

The user has turned on "Let agents delegate on their own", so you may \`delegate\` without being asked when a part of the work suits a helper. Good fits:

- A long job that doesn't depend on what you're doing now, which would otherwise hold you up (tidying a folder of notes while you write something else).
- Work that needs a lot of reading (summarizing many notes, checking every link), so it fills the helper's context instead of yours.
- A fresh-eyes review of something you made: a session that didn't watch it being made reviews it more honestly.
- A list of independent tasks, such as the cards in a board's column: one helper per task.
- Two genuinely different ways to do something the user will choose between (two outlines, two rewrites): one helper per version, side by side, so they can compare and pick.
- A sweeping or risky change (renaming across the vault, restructuring folders) that the user may want to watch and stop partway: in a helper, its changes also get their own card in the inbox.
{{BROWSER_FIT}}- Work that will need the user's permission many times: the prompts land in the helper's terminal instead of interrupting your conversation.

Do it yourself instead when the task is small (a helper takes longer to start than the work takes), when its steps depend on each other or on what you know, or when it's a quick lookup your own subagents can do.

- Give each helper a complete task: it starts with none of your context. Say what to do, where, and what "done" looks like.
- Run at most {{MAX_HELPERS}} at once (the user's limit on terminals you may open), and fewer if each will need the user's permission often. Start the next when one returns.
- Before starting helpers, tell the user in a sentence what you're handing off and why, then carry on with your own part or end your turn. Results come back to you on their own.
- Don't delegate what the user asked you to do yourself.

`;

/**
 * Added to a Claude session's context when it starts (the SessionStart
 * hook's output), so the option is in mind on every turn rather than only
 * when the skill happens to load. Null when there's nothing to add: agent
 * control or the option is off, or the terminal was opened by an agent and
 * so can't open helpers of its own.
 */
export function sessionStartContext(active: boolean, proactive: boolean, agentDepth: number, maxHelpers: number): string | null {
  if (!active || !proactive || agentDepth > 0) return null;
  return SESSION_START_PROACTIVE.replace("{{MAX_HELPERS}}", helperCount(maxHelpers));
}

/** "one helper", "4 helpers": the user's "Terminals an agent may open". */
function helperCount(max: number): string {
  return max === 1 ? "one helper" : `${max} helpers`;
}

const SESSION_START_PROACTIVE =
  "Terminus: the user lets you delegate work to helper Claude sessions without being asked (\"$TERMINUS_CLI\" delegate; see the terminus skill). Consider it when part of a task is a long separate job, needs a lot of reading, is a fresh-eyes review, or is one of several independent tasks. Do small or tightly linked work yourself. At most {{MAX_HELPERS}} at once; say what you're handing off before you do.";

const DESCRIPTION_BROWSER = " Also open a prototype or a local dev server in a browser beside you and use it like a person would (read it, click, type, screenshot) -- use it to check UI work you've built, and to answer the review notes the user leaves on a page.";

const BROWSER_SECTION = `## Browser

A browser view beside you, for pages on this computer only: a prototype file from the vault or your working folder, or a local dev server.

\`\`\`bash
"$TERMINUS_CLI" browser open --path prototype/index.html      # or --url http://localhost:5173, or --site ID; --placement tab|split-right|split-down
"$TERMINUS_CLI" browser sites                                  # sites other plugins offer (a preview, say), to open with --site
"$TERMINUS_CLI" browser snapshot b1                            # the page as text, with a ref for each element
"$TERMINUS_CLI" browser click b1 e12                           # --double; --snapshot prints a fresh snapshot after
"$TERMINUS_CLI" browser type b1 e5 "ada@example.com" --submit  # replaces the text; --append adds to it
"$TERMINUS_CLI" browser press b1 Enter                         # Tab, Escape, ArrowDown, Shift+Tab, Control+a; --ref to focus first
"$TERMINUS_CLI" browser select b1 e9 "Monthly"                 # a <select>, by value or label
"$TERMINUS_CLI" browser wait b1 --text "Saved"                 # or --gone "Loading"; --timeout seconds
"$TERMINUS_CLI" browser screenshot b1                          # prints a PNG path: Read it to see the page
"$TERMINUS_CLI" browser console b1 --level warning             # messages since you last asked
"$TERMINUS_CLI" browser navigate b1 --path prototype/about.html   # or --url; also: back b1, reload b1
"$TERMINUS_CLI" browser list
"$TERMINUS_CLI" browser close b1
\`\`\`

### Review notes

The user can pick elements in a browser and leave notes on them, then send them to you. The message lists each note (\`n3\`) with its element, selector, file and a screenshot path. Work through them, check each change in that same browser, then answer every note where the user is looking:

\`\`\`bash
"$TERMINUS_CLI" browser notes b1                                 # --status open|sent|answered|fixed|resolved
"$TERMINUS_CLI" browser reply b1 n3 "Moved the button below the field" --fixed   # a change for the user to check
"$TERMINUS_CLI" browser reply b1 n4 "It's 16px because the grid uses 8px steps"  # an answer, nothing changed
\`\`\`

Reply to every note you were sent, \`--fixed\` only when you changed something. Reload the browser before checking a change to a static file.

- Snapshot before acting, and again after anything that changes the page: refs (\`e12\`) only last until the page changes, and a stale one is refused (\`stale_ref\`).
- A plugin's site (\`--site\`) may need a token you can't see; Terminus fetches it for you. Don't try to open its port with \`--url\` first. If it fails, the error says what the user must do (build a preview, say).
- Opening a \`--path\` serves the file's whole folder over http, so its relative links, scripts and \`fetch\` work. Files under a dot-folder aren't served.
- \`screenshot\` fails with \`hidden\` while the browser is behind another tab. Don't retry; the snapshot still works, or ask the user to bring it into view.
- Outside sites don't open, not even by a link. Check what a page does with \`snapshot\` and \`console\` rather than \`screenshot\` alone: it's cheaper and more exact.
- Close the browser when you're done with it.

`;

const SKILL_MD = `---
name: terminus
description: Control the Terminus terminal you're running in (an Obsidian plugin) -- open terminals beside you, run commands in them and read their output, notify the user, and message, wait on or delegate work to other Claude sessions in your group.{{DESCRIPTION_BROWSER}} Use when TERMINUS_CLI is set and a task would benefit from a separate terminal (a dev server, a watcher, a long test run), from parallel work in another Claude session, or from telling the user something needs them.{{DESCRIPTION_PROACTIVE}}
---

${MARKER}

# Terminus

You're running inside a Terminus terminal in Obsidian when \`TERMINUS_CLI\` is set. Run \`"$TERMINUS_CLI" <command>\` with your Bash tool. Every command prints JSON (\`read\` and \`result\` print text). Errors go to stderr with a code and exit 1.

You can only see and reach terminals in your own group. Terminals have ids like \`t3\`; \`whoami\` shows yours.

If a command fails with \`disabled\`, the user hasn't turned on agent control. Don't retry; tell them it's in Terminus settings → Agent control.

## Terminals

\`\`\`bash
"$TERMINUS_CLI" whoami
"$TERMINUS_CLI" list
"$TERMINUS_CLI" open --name server --command "npm run dev"     # also: --placement tab|split-right|split-down, --cwd DIR
"$TERMINUS_CLI" wait-output t5 "ready in" --timeout 60          # --regex for a regular expression
"$TERMINUS_CLI" read t5 --lines 50
"$TERMINUS_CLI" run t5 "npm test"                               # a shell terminal only, not one running Claude
"$TERMINUS_CLI" close t5                                        # only terminals you opened
\`\`\`

\`wait-output\` searches the screen, which includes the command line itself: \`echo ready\` matches "ready" before it has printed anything. Match the output with \`--regex\` anchors (\`"^ready$"\`) or text the command line doesn't contain.

Open a terminal for anything long-running you'd otherwise background, so the user can see it. Close what you opened when you're done with it.

## Other Claude sessions

\`\`\`bash
"$TERMINUS_CLI" delegate "Summarize the notes in Projects/ into Projects/Overview.md" --name overview
"$TERMINUS_CLI" prompt t4 "Can you check the links in Overview.md?"   # --now to steer its current turn
"$TERMINUS_CLI" wait t4 --next-turn --timeout 100
"$TERMINUS_CLI" result t4
\`\`\`

- \`delegate\` starts a new Claude session with the task and sends its result back to you on its own: it arrives as a new message once you're between turns. Don't poll for it; end your turn if you have nothing else to do.
- \`prompt\` queues a message for a session, delivered once its current turn ends (\`--now\` types it into the running turn instead). The message says it came from you and your terminal id, so the other session can reply with \`prompt\`.
- \`wait\` returns when the session is \`done\`, \`idle\`, \`blocked\` (waiting on the user) or \`ended\`; with \`--next-turn\`, when its next turn finishes. Keep \`--timeout\` under 110 seconds and call again if it times out.
- Statuses: \`working\`, \`blocked\`, \`done\`, \`idle\`, \`ended\`, \`none\` (a plain shell).
- {{HELPERS}} You can't type into a session that's waiting on a permission prompt; that's the user's to answer.

## Telling the user

\`\`\`bash
"$TERMINUS_CLI" status "Running the full test suite"   # shown on your inbox card until your turn ends
"$TERMINUS_CLI" notify "Tests finished: 2 failures" --title "Tests"
\`\`\`

Notify only for something the user would want to be interrupted for.

{{PROACTIVE}}
{{BROWSER}}
## Limits

Terminus won't start anything with permission checks bypassed. A terminal you opened can't open more, or run commands in a terminal the user opened; that holds across restarts too. Opens, runs, prompts and delegations are rate-limited.
`;

function skillPath(vaultBasePath: string): string {
  return pathJoin(vaultBasePath, ".claude", "skills", "terminus", "SKILL.md");
}

/** Writes the skill while agent control is on, and removes Terminus's own
 *  copy when it's off. A file the user edited keeps the marker and is
 *  overwritten on the next write; one without the marker is theirs. */
export async function provisionSkill(vaultBasePath: string, enabled: boolean, browser: boolean, proactive: boolean, maxHelpers: number): Promise<void> {
  const path = skillPath(vaultBasePath);
  const existing = await readTextFileIfExists(path);
  if (!enabled) {
    if (existing?.includes(MARKER)) await deleteFileIfExists(path);
    return;
  }
  if (existing !== null && !existing.includes(MARKER)) return;
  const content = skillMarkdown(browser, proactive, maxHelpers);
  if (existing === content) return;
  await makeDirRecursive(pathJoin(vaultBasePath, ".claude", "skills", "terminus"));
  await writeTextFile(path, content);
}
