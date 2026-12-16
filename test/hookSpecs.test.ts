import { describe, it } from "node:test";
import assert from "node:assert";
import { hookSettingsFile, terminusHooks, type BridgePaths } from "../src/hooks/hookSpecs";

const paths: BridgePaths = {
  hookBridge: "/vault/.obsidian/plugins/terminus/resources/hook-bridge.sh",
  turnEnd: "/vault/.obsidian/plugins/terminus/resources/turn-end-bridge.sh",
  notification: "/vault/.obsidian/plugins/terminus/resources/notification-bridge.sh",
  sessionEvent: "/vault/.obsidian/plugins/terminus/resources/session-event-bridge.sh",
};

function events(file: ReturnType<typeof hookSettingsFile>): string[] {
  return Object.keys(file.hooks).sort();
}

describe("the --settings hooks file", () => {
  it("carries the turn-end and needs-input hooks in every experience", () => {
    for (const experience of ["classic", "multi-agent"] as const) {
      const file = hookSettingsFile(terminusHooks(paths, { experience, trackSubagents: false }));
      assert.deepStrictEqual(file.hooks.Stop, [{ hooks: [{ type: "command", command: paths.turnEnd, timeout: 10 }] }]);
      assert.deepStrictEqual(file.hooks.Notification, [{ hooks: [{ type: "command", command: paths.notification, timeout: 5 }] }]);
    }
  });

  it("holds only the hooks the options call for", () => {
    const classic = hookSettingsFile(terminusHooks(paths, { experience: "classic", trackSubagents: true }));
    assert.deepStrictEqual(events(classic), ["Notification", "PostToolUse", "PreToolUse", "SessionStart", "Stop", "UserPromptSubmit"]);
    assert.deepStrictEqual(classic.hooks.PreToolUse?.map((e) => e.matcher), ["Edit|Write|NotebookEdit", "Bash"]);

    const multi = hookSettingsFile(terminusHooks(paths, { experience: "multi-agent", trackSubagents: false }));
    assert.deepStrictEqual(events(multi), ["Notification", "PostToolUse", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "StopFailure", "UserPromptSubmit"]);

    const tracked = hookSettingsFile(terminusHooks(paths, { experience: "multi-agent", trackSubagents: true }));
    assert.ok(tracked.hooks.SubagentStart && tracked.hooks.SubagentStop);
    assert.deepStrictEqual(tracked.hooks.PreToolUse?.map((e) => e.matcher), ["Edit|Write|NotebookEdit", "Bash", "Agent|Task"]);
    // Which files Claude read, for a group's "Claude also opened": Multi-agent only.
    assert.deepStrictEqual(multi.hooks.PostToolUse?.map((e) => e.matcher), ["Bash", "Read"]);
    assert.deepStrictEqual(classic.hooks.PostToolUse?.map((e) => e.matcher), ["Bash"]);
  });

  it("quotes a bridge path with a space, the same way as the vault's file", () => {
    const spaced = { ...paths, turnEnd: "/Users/me/My Notes/.obsidian/plugins/terminus/resources/turn-end-bridge.sh" };
    const file = hookSettingsFile(terminusHooks(spaced, { experience: "classic", trackSubagents: false }));
    assert.equal(file.hooks.Stop?.[0]?.hooks[0]?.command, `'${spaced.turnEnd}'`);
  });

  it("lists an unwanted hook for removal from the vault's file rather than dropping it", () => {
    const specs = terminusHooks(paths, { experience: "classic", trackSubagents: false });
    const unwanted = specs.filter((s) => !s.wanted).map((s) => s.event);
    assert.deepStrictEqual(unwanted.sort(), ["PostToolUse", "PreToolUse", "SessionEnd", "StopFailure", "SubagentStart", "SubagentStop"]);
  });
});
