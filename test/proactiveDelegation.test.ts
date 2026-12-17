import { after, before, describe, it } from "node:test";
import assert from "node:assert";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { sessionStartContext, skillMarkdown } from "../src/agentApi/skill";
import { ReviewServer } from "../src/server/ReviewServer";

describe("skill text for delegating unasked", () => {
  it("leaves the skill as it was while the option is off", () => {
    for (const browser of [false, true]) {
      const md = skillMarkdown(browser, false);
      assert.ok(md.includes("don't start more than one or two helpers for a task"));
      assert.ok(!md.includes("Delegating on your own"));
      assert.ok(!md.includes("allowed delegating without being asked"));
      assert.ok(!md.includes("{{"), "no placeholder left behind");
      assert.ok(md.includes("interrupted for.\n\n" + (browser ? "## Browser" : "## Limits")));
    }
  });

  it("quotes the user's limit on terminals an agent may open", () => {
    assert.ok(skillMarkdown(false, true, 2).includes("at most 2 helpers at once"));
    assert.ok(skillMarkdown(false, true, 1).includes("at most one helper at once"));
    assert.ok(sessionStartContext(true, true, 0, 6)?.includes("At most 6 helpers at once"));
  });

  it("adds the guidance and lifts the one-or-two cap while it's on", () => {
    for (const browser of [false, true]) {
      const md = skillMarkdown(browser, true);
      assert.ok(md.includes("## Delegating on your own"));
      assert.ok(md.includes("at most 4 helpers at once"), "the default limit");
      assert.ok(!md.includes("one or two helpers"));
      assert.ok((md.split("\n---\n")[0] ?? "").includes("allowed delegating without being asked"), "in the description, which decides when the skill loads");
      assert.ok(!md.includes("{{"));
      assert.equal(md.includes("## Browser"), browser);
      assert.equal(md.includes("Checking UI work in the browser"), browser, "the browser fit only when agents may use it");
      assert.ok(md.includes("Two genuinely different ways"));
      assert.ok(!md.includes("anything they'd want to watch you do"));
    }
  });
});

describe("session-start context", () => {
  it("is given only to the user's own terminals, with the option and agent control on", () => {
    assert.ok(sessionStartContext(true, true, 0, 4)?.includes("delegate"));
    assert.equal(sessionStartContext(true, false, 0, 4), null);
    assert.equal(sessionStartContext(false, true, 0, 4), null);
    assert.equal(sessionStartContext(true, true, 1, 4), null, "a helper can't open helpers of its own");
  });
});

describe("session-event bridge output", () => {
  const BRIDGE = join(__dirname, "..", "..", "resources", "session-event-bridge.sh");
  const TOKEN = "bridge-token";
  const server = new ReviewServer();
  let port = 0;
  const received: unknown[] = [];

  before(async () => {
    port = await server.start();
    server.register(TOKEN, {
      onChangeApplied: async () => {},
      onShellCommand: async () => {},
      onTurnEnd: () => {},
      onNeedsAttention: () => {},
      // Answers every event, to show only SessionStart's and
      // UserPromptSubmit's answers get out (the two Claude Code adds to the
      // session's context: a Terminus group's notes ride on them).
      onSessionEvent: (payload) => {
        received.push(payload);
        return "NOTE FOR CONTEXT";
      },
    });
  });

  after(async () => {
    await server.stop();
  });

  function bridge(event: string, token = TOKEN, extra: object = {}): Promise<{ status: number; stdout: string }> {
    return new Promise((resolve) => {
      const child = execFile(
        "bash",
        [BRIDGE],
        { env: { PATH: process.env.PATH, TERMINUS_HOOK_PORT: String(port), TERMINUS_HOOK_TOKEN: token }, encoding: "utf8" },
        (err, stdout) => resolve({ status: err ? 1 : 0, stdout })
      );
      child.stdin?.end(JSON.stringify({ hook_event_name: event, session_id: "s1", cwd: "/vault", ...extra }));
    });
  }

  it("prints what the plugin answers at SessionStart and UserPromptSubmit", async () => {
    for (const event of ["SessionStart", "UserPromptSubmit"]) {
      assert.deepEqual(await bridge(event), { status: 0, stdout: "NOTE FOR CONTEXT\n" }, event);
    }
  });

  it("prints nothing for any other event", async () => {
    for (const event of ["SessionEnd", "StopFailure"]) {
      assert.deepEqual(await bridge(event), { status: 0, stdout: "" }, event);
    }
  });

  // A group's "Claude also opened" hears of each file Claude reads, and
  // nothing goes back into the session's context.
  it("passes on the Read tool's PostToolUse, printing nothing", async () => {
    received.length = 0;
    const read = { tool_name: "Read", tool_input: { file_path: "/vault/Notes/a.md" } };
    assert.deepEqual(await bridge("PostToolUse", TOKEN, read), { status: 0, stdout: "" });
    assert.equal((received[0] as { tool_input?: { file_path?: string } })?.tool_input?.file_path, "/vault/Notes/a.md");
  });

  // A file the user asked the group to ignore: the plugin's answer is
  // Claude Code's decision on the read, so it goes back out.
  it("prints the plugin's answer to the Read tool's PreToolUse", async () => {
    received.length = 0;
    const read = { tool_name: "Read", tool_input: { file_path: "/vault/DESIGN.md" } };
    assert.deepEqual(await bridge("PreToolUse", TOKEN, read), { status: 0, stdout: "NOTE FOR CONTEXT\n" });
    assert.equal(received.length, 1);
  });

  it("prints nothing for the Agent tool's PreToolUse", async () => {
    const agent = { tool_name: "Agent", tool_use_id: "t1", tool_input: { description: "look" } };
    assert.deepEqual(await bridge("PreToolUse", TOKEN, agent), { status: 0, stdout: "" });
  });

  it("drops another tool's PostToolUse", async () => {
    received.length = 0;
    await bridge("PostToolUse", TOKEN, { tool_name: "Grep", tool_input: { pattern: "x" } });
    assert.equal(received.length, 0);
  });

  it("prints nothing when the token is unknown", async () => {
    assert.deepEqual(await bridge("SessionStart", "wrong"), { status: 0, stdout: "" });
  });
});
