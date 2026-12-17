import type { Experience } from "../settings";
import { hookCommand } from "./hookCommand";

export type HookEvent =
  | "PreToolUse"
  | "PostToolUse"
  | "Stop"
  | "Notification"
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "StopFailure"
  | "SubagentStart"
  | "SubagentStop";

export interface HookCommandEntry {
  type: "command";
  command: string;
  timeout?: number;
}

export interface HookMatcherEntry {
  /** Absent for events that don't run per-tool, e.g. Stop. */
  matcher?: string;
  hooks: HookCommandEntry[];
}

export interface HookOptions {
  experience: Experience;
  /** Only honoured in Multi-agent. */
  trackSubagents: boolean;
}

/** The four bridge scripts, as absolute paths (see provisionSettings.ts). */
export interface BridgePaths {
  hookBridge: string;
  turnEnd: string;
  notification: string;
  sessionEvent: string;
}

/** One of our hook entries, and whether the options call for it: one that
 *  isn't wanted is removed from the vault's settings file if it's there. */
export interface HookSpec {
  event: HookEvent;
  matcher?: string;
  /** Already quoted for the shell (hookCommand). */
  command: string;
  timeout: number;
  /** For a second entry of one command under one event (see ensureHook). */
  distinctMatcher?: boolean;
  wanted: boolean;
}

/** The settings file Terminus hands `claude` with --settings, in every
 *  Terminus terminal, so its hooks run in whatever folder Claude starts in
 *  (see the shell integration's `claude` wrapper). Written into the plugin's
 *  own folder, beside resources/. */
export const HOOK_SETTINGS_FILE = "claude-settings.json";

/** Hooks only the Multi-agent experience installs, all through the one
 *  session-event bridge. Switching back to Classic removes them again, so a
 *  Classic vault's settings file keeps only the shared set below. */
const MULTI_AGENT_ONLY_EVENTS: HookEvent[] = ["SessionEnd", "StopFailure"];

/** Also on the session-event bridge, but installed in both experiences,
 *  because indirect-write detection runs in both and needs both signals:
 *
 *  UserPromptSubmit says "a turn is beginning", which is when the git
 *  baseline is taken. Without it the first turn of a session has nothing to
 *  compare against, and later turns measure from the previous turn's end --
 *  which would credit Claude with whatever the user changed in between.
 *
 *  SessionStart says "a new Claude session", a /clear included, which is
 *  what resets the per-session tracking (see TerminalView.onSessionEvent).
 *  Without it in Classic, a file accounted for before a /clear stayed
 *  accounted for after one, so an indirect write to it went unreported. */
const SHARED_SESSION_EVENTS: HookEvent[] = ["SessionStart", "UserPromptSubmit"];

/** Subagent tracking's hooks, also on the session-event bridge: installed
 *  only in Multi-agent with "Track subagents" on. */
const SUBAGENT_EVENTS: HookEvent[] = ["SubagentStart", "SubagentStop"];

const MATCHER = "Edit|Write|NotebookEdit";
/** Bash, on both PreToolUse and PostToolUse. Claude writes a note with
 *  `cat > note.md <<'EOF'` as readily as with the Write tool, and with only
 *  the three file tools matched that whole class of change reached no
 *  review panel at all. A command's effect isn't in its payload, so it
 *  takes the pair: pre snapshots the files it looks like it will write,
 *  post records what actually changed (see TerminalView.onShellCommand).
 *  Its own matcher group rather than a widening of MATCHER, so the entry
 *  users already have is left exactly as it is. */
const BASH_MATCHER = "Bash";
/** The lead's Agent tool call, for the subagent's task description. "Task"
 *  is the tool's older name. A separate PreToolUse entry on the session-event
 *  bridge, so it never reaches hook-bridge.sh's snapshot code. */
const AGENT_MATCHER = "Agent|Task";
/** The Read tool, after it ran: which files a session read, for a Terminus
 *  group's "Claude also opened". Multi-agent only, on the session-event
 *  bridge; its output isn't added to Claude's context (PostToolUse's isn't),
 *  and the plugin answers nothing anyway. Grep and Glob aren't matched:
 *  they search files, they don't read them. */
const READ_MATCHER = "Read";
/** The Read tool, before it runs, on the session-event bridge too: a file
 *  the user asked a Terminus group's sessions to ignore is refused (see
 *  groupNotesContext.ts ignoredReadDenial). Any other read gets an empty
 *  answer and goes ahead, as it does when Obsidian doesn't answer at all.
 *  Multi-agent only. Grep, Glob and Bash aren't matched: Claude is also
 *  told to leave the file alone, and this only backs that up. */
const IGNORE_READ_MATCHER = "Read";
// Short: the hook no longer waits on a human decision (see ReviewServer),
// just a local server round-trip to record the pre-edit snapshot, so this
// only needs to cover slow disk I/O, not review time.
const DEFAULT_TIMEOUT_SECONDS = 15;
// Shorter still: the Stop bridge posts a bodyless "turn is over" ping and
// reads nothing back, and it runs while Claude is trying to finish -- so it
// gets the tightest budget of the two.
const TURN_END_TIMEOUT_SECONDS = 10;
// Same bodyless-ping shape as Stop, and same reasoning: nothing here should
// ever be slow enough to need more than a few seconds.
const NOTIFICATION_TIMEOUT_SECONDS = 5;
// Same again: one small POST, and SessionStart/UserPromptSubmit run while
// the user is waiting for Claude to start.
const SESSION_EVENT_TIMEOUT_SECONDS = 5;

/**
 * Every hook entry of ours, in the order they're written: always PreToolUse
 * (record each write for review), Stop (turn is over), Notification (Claude
 * needs permission or is waiting on the user) and the Bash pair, plus
 * SessionStart and UserPromptSubmit; in Multi-agent also SessionEnd and
 * StopFailure and the Read tool's PreToolUse and PostToolUse, and, while subagents are
 * tracked, the Agent tool's PreToolUse, SubagentStart and SubagentStop. The ones the options don't
 * call for come back with `wanted: false`.
 */
export function terminusHooks(paths: BridgePaths, options: HookOptions): HookSpec[] {
  const multiAgent = options.experience === "multi-agent";
  const trackSubagents = multiAgent && options.trackSubagents;
  const bridge = hookCommand(paths.hookBridge);
  const session = { command: hookCommand(paths.sessionEvent), timeout: SESSION_EVENT_TIMEOUT_SECONDS };

  return [
    { event: "PreToolUse", matcher: MATCHER, command: bridge, timeout: DEFAULT_TIMEOUT_SECONDS, wanted: true },
    { event: "Stop", command: hookCommand(paths.turnEnd), timeout: TURN_END_TIMEOUT_SECONDS, wanted: true },
    { event: "Notification", command: hookCommand(paths.notification), timeout: NOTIFICATION_TIMEOUT_SECONDS, wanted: true },
    // Both experiences: Classic's Pending Changes and the Multi-agent inbox
    // are fed by the same store, so a shell write belongs in both.
    { event: "PreToolUse", matcher: BASH_MATCHER, command: bridge, timeout: DEFAULT_TIMEOUT_SECONDS, distinctMatcher: true, wanted: true },
    { event: "PostToolUse", matcher: BASH_MATCHER, command: bridge, timeout: DEFAULT_TIMEOUT_SECONDS, distinctMatcher: true, wanted: true },
    ...MULTI_AGENT_ONLY_EVENTS.map((event) => ({ event, ...session, wanted: multiAgent })),
    ...SHARED_SESSION_EVENTS.map((event) => ({ event, ...session, wanted: true })),
    ...SUBAGENT_EVENTS.map((event) => ({ event, ...session, wanted: trackSubagents })),
    // Two session-event entries under PreToolUse, told apart by matcher, so
    // that one going (subagent tracking off) never takes the other with it.
    { event: "PreToolUse", matcher: AGENT_MATCHER, ...session, distinctMatcher: true, wanted: trackSubagents },
    { event: "PreToolUse", matcher: IGNORE_READ_MATCHER, ...session, distinctMatcher: true, wanted: multiAgent },
    // Likewise the only session-event entry under PostToolUse.
    { event: "PostToolUse", matcher: READ_MATCHER, ...session, wanted: multiAgent },
  ];
}

/**
 * The --settings file: just our wanted hooks, nothing else. Claude Code
 * merges a hook from --settings with the same one in the vault's
 * .claude/settings.local.json and runs it once (checked against Claude
 * Code 2.1), so a session started in the vault isn't announced twice.
 */
export function hookSettingsFile(specs: HookSpec[]): { hooks: Partial<Record<HookEvent, HookMatcherEntry[]>> } {
  const hooks: Partial<Record<HookEvent, HookMatcherEntry[]>> = {};
  for (const spec of specs) {
    if (!spec.wanted) continue;
    (hooks[spec.event] ??= []).push({
      ...(spec.matcher === undefined ? {} : { matcher: spec.matcher }),
      hooks: [{ type: "command", command: spec.command, timeout: spec.timeout }],
    });
  }
  return { hooks };
}
