import { bypassFlagIn } from "../agentApi/policy";
import { TERMINAL_COLOR_PALETTE } from "../terminal/colorPalette";

/**
 * What another plugin asks for when it starts Claude sessions through
 * Terminus's API (`startAgents`), checked and turned into the commands the
 * terminals run. Kept free of Obsidian so it can be tested.
 */

export interface AgentLaunchSpec {
  /** The group the sessions open in: a new one with this name. */
  group: {
    name: string;
    /** A vault path to link as the group's main note, such as the file the agents work on. */
    note?: string;
  };
  agents: {
    /** The terminal's name, such as "Variation 2". */
    name: string;
    /** The first message, submitted once Claude is ready. */
    prompt: string;
    /** Extra arguments for `claude`, such as ["--mcp-config", path]. Never a permission bypass. */
    args?: string[];
    /** A palette colour name (Red, Blue…) or a colour value; the group's colour when left out. */
    color?: string;
    /**
     * The folder the session starts in, as a full path, such as the codebase
     * it works on: Claude Code then reads that project's CLAUDE.md and
     * settings. The vault when left out. Since version 3.
     */
    cwd?: string;
  }[];
}

export interface AgentLaunch {
  name: string;
  prompt: string;
  command: string;
  color: string | null;
  /** The folder to start in, or null for the vault. */
  cwd: string | null;
}

/** A full path on macOS, Linux or Windows (a drive or a network share). */
function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
}

/** The folder to start a session in: a full path, or null when left out. Throws on anything else. */
export function agentCwd(cwd: unknown, what: string): string | null {
  if (cwd === undefined || cwd === null || cwd === "") return null;
  if (typeof cwd !== "string") throw new Error(`${what} must be a string`);
  if (cwd.length > 1000) throw new Error(`${what} is longer than 1000 characters`);
  if ([...cwd].some((c) => c.charCodeAt(0) < 0x20)) throw new Error(`${what} can't contain control characters`);
  if (!isAbsolutePath(cwd)) throw new Error(`${what} must be a full path`);
  return cwd;
}

/** At most this many sessions in one call: a few side by side, not a swarm. */
export const MAX_AGENTS = 8;

/** Quotes one argument for a POSIX shell input line, when it needs it. */
export function shellArg(arg: string): string {
  if (arg !== "" && !/[^\w@%+=:,./-]/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function text(value: unknown, what: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} is required`);
  if (value.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return value;
}

/** A palette colour by name, or a plain colour value; anything else is refused. */
export function agentColor(color: unknown): string | null {
  if (color === undefined || color === null || color === "") return null;
  if (typeof color !== "string") throw new Error("color must be a string");
  const named = TERMINAL_COLOR_PALETTE.find((c) => c.name.toLowerCase() === color.trim().toLowerCase());
  if (named) return named.value;
  if (/^#[0-9a-f]{3,8}$/i.test(color.trim())) return color.trim();
  throw new Error(`Unknown color "${color}"; use a palette name such as Blue, or a hex value`);
}

/** Checks a request from another plugin and builds each session's command. Throws on anything wrong. */
export function planAgentLaunch(spec: unknown): { groupName: string; note: string | null; agents: AgentLaunch[] } {
  if (typeof spec !== "object" || spec === null) throw new Error("startAgents needs { group, agents }");
  const s = spec as Partial<AgentLaunchSpec>;
  const groupName = text(s.group?.name, "group.name", 80).trim();
  const note = s.group?.note === undefined ? null : text(s.group.note, "group.note", 1000);
  if (!Array.isArray(s.agents) || s.agents.length === 0) throw new Error("agents must list at least one session");
  if (s.agents.length > MAX_AGENTS) throw new Error(`At most ${MAX_AGENTS} sessions at once`);
  const agents = s.agents.map((a, i) => {
    const what = `agents[${i}]`;
    const args = a.args ?? [];
    if (!Array.isArray(args) || args.some((x) => typeof x !== "string")) throw new Error(`${what}.args must be a list of strings`);
    const command = ["claude", ...args.map(shellArg)].join(" ");
    if (/[\r\n]/.test(command)) throw new Error(`${what}.args can't contain line breaks`);
    const bypass = bypassFlagIn(args.join(" "));
    if (bypass) throw new Error(`Terminus doesn't start sessions with ${bypass}`);
    return { name: text(a.name, `${what}.name`, 60).trim(), prompt: text(a.prompt, `${what}.prompt`, 20000), command, color: agentColor(a.color), cwd: agentCwd(a.cwd, `${what}.cwd`) };
  });
  return { groupName, note, agents };
}
