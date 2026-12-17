import type { HookEvent, HookMatcherEntry } from "./hookSpecs";

/** A Claude Code settings file, as far as its hooks go: everything else in
 *  it is the user's and passes through untouched. */
export interface ClaudeSettingsFile {
  hooks?: Partial<Record<HookEvent, HookMatcherEntry[]>> & { [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * Adds one hook entry for `event` if the user's file doesn't already have it,
 * and migrates its timeout if we've since changed our mind about the value.
 * Matched on the command path alone -- that's the part that identifies the
 * entry as ours, and rewriting a matcher the user has deliberately widened
 * would be us clobbering their file. Returns whether anything changed, so the
 * caller can skip the write entirely on the common no-op load.
 */
export function ensureHook(
  hooks: NonNullable<ClaudeSettingsFile["hooks"]>,
  event: HookEvent,
  spec: { matcher?: string; command: string; timeout: number; distinctMatcher?: boolean }
): boolean {
  const entries = (hooks[event] ??= []);

  // `distinctMatcher` is for the second entry a command has under one event:
  // hook-bridge.sh is under PreToolUse for both the file tools and Bash, and
  // matching on the command alone would find the file-tool entry and never
  // add the Bash one. Everything else keeps the command-only match, so a
  // matcher the user has deliberately widened is still left alone.
  const existing = entries
    .filter((entry) => !spec.distinctMatcher || entry.matcher === spec.matcher)
    .flatMap((entry) => entry.hooks ?? [])
    .find((h) => h.command === spec.command);
  if (!existing) {
    entries.push({
      // Omitted entirely for Stop/Notification: neither runs per-tool, so
      // there's nothing for a matcher to match against.
      ...(spec.matcher === undefined ? {} : { matcher: spec.matcher }),
      hooks: [{ type: "command", command: spec.command, timeout: spec.timeout }],
    });
    return true;
  }
  if (existing.timeout !== spec.timeout) {
    // Migrate vaults provisioned before we settled on this budget (e.g. the
    // PreToolUse hook back when it still waited on a human decision).
    existing.timeout = spec.timeout;
    return true;
  }
  return false;
}

/**
 * Removes our entry for `event` (matched on the command path, like
 * ensureHook) and tidies up after it: a matcher group left with no hooks is
 * dropped, and so is the event itself once nothing else is under it. Any
 * hook the user added under the same event stays. Returns whether anything
 * changed.
 */
export function removeHook(
  hooks: NonNullable<ClaudeSettingsFile["hooks"]>,
  event: HookEvent,
  spec: { matcher?: string; command: string; distinctMatcher?: boolean }
): boolean {
  const entries = hooks[event];
  if (!entries) return false;

  let changed = false;
  for (const entry of entries) {
    // The same rule as ensureHook: an entry that shares its command with
    // another under this event is only the one with its own matcher.
    if (spec.distinctMatcher && entry.matcher !== spec.matcher) continue;
    const kept = (entry.hooks ?? []).filter((h) => h.command !== spec.command);
    if (kept.length !== (entry.hooks ?? []).length) {
      entry.hooks = kept;
      changed = true;
    }
  }
  if (!changed) return false;

  const remaining = entries.filter((entry) => (entry.hooks ?? []).length > 0);
  if (remaining.length > 0) hooks[event] = remaining;
  else delete hooks[event];
  return true;
}
