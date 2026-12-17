import { App, FileSystemAdapter, PluginManifest } from "obsidian";
import { appendTextFile, makeDirRecursive, pathJoin, readTextFileIfExists, writeTextFile } from "terminus-node-bridge";
import { quoteLegacyCommands } from "./hookCommand";
import { ensureHook, removeHook, type ClaudeSettingsFile } from "./hookEntries";
import { HOOK_SETTINGS_FILE, hookSettingsFile, terminusHooks, type BridgePaths, type HookOptions } from "./hookSpecs";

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
    const specChanged = spec.wanted ? ensureHook(hooks, spec.event, spec) : removeHook(hooks, spec.event, spec);
    changed ||= specChanged;
  }

  if (changed) {
    await writeTextFile(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  }

  await ensureGitignoreEntry(basePath);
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
