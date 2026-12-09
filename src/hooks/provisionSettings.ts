import { App, FileSystemAdapter, PluginManifest } from "obsidian";
import { appendTextFile, makeDirRecursive, pathJoin, readTextFileIfExists, writeTextFile } from "terminus-node-bridge";
import { quoteLegacyCommands } from "./hookCommand";
import { HOOK_SETTINGS_FILE, hookSettingsFile, terminusHooks, type BridgePaths, type HookEvent, type HookMatcherEntry, type HookOptions } from "./hookSpecs";

interface ClaudeSettingsFile {
  hooks?: Partial<Record<HookEvent, HookMatcherEntry[]>> & { [key: string]: unknown };
  [key: string]: unknown;
}

function isClaudeSettingsFile(value: unknown): value is ClaudeSettingsFile {
  return typeof value === "object" && value !== null;
}

const GITIGNORE_LINE = ".claude/settings.local.json";

export function getVaultBasePath(app: App): string {
  const adapter = app.vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) {
    throw new Error("Terminus requires a desktop vault (FileSystemAdapter)");
  }
  return adapter.getBasePath();
}

function pluginPath(app: App, manifest: PluginManifest, ...parts: string[]): string {
  return pathJoin(getVaultBasePath(app), app.vault.configDir, "plugins", manifest.id, ...parts);
}

function resourcePath(app: App, manifest: PluginManifest, fileName: string): string {
  return pluginPath(app, manifest, "resources", fileName);
}

export function getHookBridgePath(app: App, manifest: PluginManifest): string {
  return resourcePath(app, manifest, "hook-bridge.sh");
}

export function getTurnEndBridgePath(app: App, manifest: PluginManifest): string {
  return resourcePath(app, manifest, "turn-end-bridge.sh");
}

export function getNotificationBridgePath(app: App, manifest: PluginManifest): string {
  return resourcePath(app, manifest, "notification-bridge.sh");
}

export function getSessionEventBridgePath(app: App, manifest: PluginManifest): string {
  return resourcePath(app, manifest, "session-event-bridge.sh");
}

function bridgePaths(app: App, manifest: PluginManifest): BridgePaths {
  return {
    hookBridge: getHookBridgePath(app, manifest),
    turnEnd: getTurnEndBridgePath(app, manifest),
    notification: getNotificationBridgePath(app, manifest),
    sessionEvent: getSessionEventBridgePath(app, manifest),
  };
}

/**
 * Wires our hooks up for the given options in two places:
 *
 * - The plugin's own claude-settings.json, which every Terminus terminal
 *   hands `claude` with --settings (see the shell integration), so the hooks
 *   run wherever Claude is started: a terminal left in a project folder
 *   outside the vault, or a helper opened in its sender's folder. Written
 *   first, so a vault settings file we can't parse doesn't cost it.
 * - The vault's project-scoped .claude/settings.local.json, for a Claude
 *   started in the vault some other way (a shell without the integration,
 *   or `command claude`). Idempotent; hooks the options don't call for are
 *   removed, and hooks or settings the user already has there are never
 *   clobbered.
 *
 * Claude Code runs a hook found in both once.
 */
export async function provisionClaudeSettings(app: App, manifest: PluginManifest, options: HookOptions): Promise<void> {
  const paths = bridgePaths(app, manifest);
  const specs = terminusHooks(paths, options);

  const hookSettingsPath = pluginPath(app, manifest, HOOK_SETTINGS_FILE);
  const hookSettings = JSON.stringify(hookSettingsFile(specs), null, 2) + "\n";
  if ((await readTextFileIfExists(hookSettingsPath)) !== hookSettings) {
    await writeTextFile(hookSettingsPath, hookSettings);
  }

  const basePath = getVaultBasePath(app);
  const claudeDir = pathJoin(basePath, ".claude");
  const settingsPath = pathJoin(claudeDir, "settings.local.json");

  await makeDirRecursive(claudeDir);

  const raw = await readTextFileIfExists(settingsPath);
  let settings: ClaudeSettingsFile = {};
  if (raw && raw.trim()) {
    const parsed: unknown = JSON.parse(raw);
    if (isClaudeSettingsFile(parsed)) settings = parsed;
  }

  const hooks = (settings.hooks ??= {});

  // Entries written before commands were quoted fail for a path with a space.
  let changed = quoteLegacyCommands(hooks as Record<string, Array<{ hooks?: Array<{ command?: string }> }>>, [paths.hookBridge, paths.turnEnd, paths.notification, paths.sessionEvent]);

  // Not `changed ||= ensureHook(...)`: once something changed, that would
  // skip the call, and a fresh vault would be missing the later hooks.
  for (const spec of specs) {
    const specChanged = spec.wanted ? ensureHook(hooks, spec.event, spec) : removeHook(hooks, spec.event, spec.command);
    changed ||= specChanged;
  }

  if (changed) {
    await writeTextFile(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  }

  await ensureGitignoreEntry(basePath);
}

/**
 * Adds one hook entry for `event` if the user's file doesn't already have it,
 * and migrates its timeout if we've since changed our mind about the value.
 * Matched on the command path alone -- that's the part that identifies the
 * entry as ours, and rewriting a matcher the user has deliberately widened
 * would be us clobbering their file. Returns whether anything changed, so the
 * caller can skip the write entirely on the common no-op load.
 */
function ensureHook(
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
function removeHook(hooks: NonNullable<ClaudeSettingsFile["hooks"]>, event: HookEvent, command: string): boolean {
  const entries = hooks[event];
  if (!entries) return false;

  let changed = false;
  for (const entry of entries) {
    const kept = (entry.hooks ?? []).filter((h) => h.command !== command);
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

async function ensureGitignoreEntry(basePath: string): Promise<void> {
  const gitignorePath = pathJoin(basePath, ".gitignore");
  const existing = (await readTextFileIfExists(gitignorePath)) ?? "";

  const lines = existing.split("\n");
  if (lines.some((l) => l.trim() === GITIGNORE_LINE)) return;

  const needsNewline = existing.length > 0 && !existing.endsWith("\n");
  const addition = `${needsNewline ? "\n" : ""}${GITIGNORE_LINE}\n`;
  await appendTextFile(gitignorePath, addition);
}
