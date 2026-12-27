import { describe, it } from "node:test";
import assert from "node:assert";
import { MAX_AGENTS, agentColor, agentCwd, planAgentLaunch, shellArg } from "../src/browser/agentLaunch";

describe("starting sessions for another plugin", () => {
  it("quotes arguments only when they need it", () => {
    assert.equal(shellArg("--mcp-config"), "--mcp-config");
    assert.equal(shellArg("/vault/.obsidian/plugins/x/a.json"), "/vault/.obsidian/plugins/x/a.json");
    assert.equal(shellArg("My vault/a b.json"), "'My vault/a b.json'");
    assert.equal(shellArg("it's; rm -rf ~"), "'it'\\''s; rm -rf ~'");
    assert.equal(shellArg(""), "''");
  });

  it("builds each session's command", () => {
    const plan = planAgentLaunch({
      group: { name: "Home screen variations", note: "Designs/Home.design" },
      agents: [
        { name: "Variation 1", prompt: "Make it calm", args: ["--mcp-config", "/vault/a b.json"], color: "Blue" },
        { name: "Variation 2", prompt: "Make it bold" },
      ],
    });
    assert.deepEqual(plan.group, { name: "Home screen variations", note: "Designs/Home.design" });
    assert.equal(plan.agents[0]!.command, "claude --mcp-config '/vault/a b.json'");
    assert.match(plan.agents[0]!.color ?? "", /color-blue/);
    assert.equal(plan.agents[1]!.command, "claude");
    assert.equal(plan.agents[1]!.color, null);
  });

  it("refuses permission bypasses, line breaks and too many sessions", () => {
    const one = (args: string[]) => () => planAgentLaunch({ group: { name: "g" }, agents: [{ name: "a", prompt: "p", args }] });
    assert.throws(one(["--dangerously-skip-permissions"]), /doesn't start sessions/);
    assert.throws(one(["--permission-mode", "bypassPermissions"]), /doesn't start sessions/);
    assert.throws(one(["a\nb"]), /line breaks/);
    const many = Array.from({ length: MAX_AGENTS + 1 }, (_, i) => ({ name: `a${i}`, prompt: "p" }));
    assert.throws(() => planAgentLaunch({ group: { name: "g" }, agents: many }), /At most/);
    assert.throws(() => planAgentLaunch({ group: { name: "" }, agents: [{ name: "a", prompt: "p" }] }), /group.name/);
  });

  it("adds to an open group by its id, which keeps its own name and note", () => {
    const agents = [{ name: "a", prompt: "p" }];
    assert.deepEqual(planAgentLaunch({ group: { id: "g1" }, agents }).group, { id: "g1" });
    assert.throws(() => planAgentLaunch({ group: { id: "g1", name: "Other" }, agents }), /not both/);
    assert.throws(() => planAgentLaunch({ group: { id: "" }, agents }), /group.id/);
    assert.throws(() => planAgentLaunch({ group: { id: 4 }, agents }), /group.id/);
    assert.throws(() => planAgentLaunch({ agents }), /group.name/);
  });

  it("starts a session in the folder it asks for, or the vault", () => {
    const plan = planAgentLaunch({
      group: { name: "Build" },
      agents: [
        { name: "Build Cart", prompt: "Build it", cwd: "/Users/me/code/shop" },
        { name: "Other", prompt: "p" },
      ],
    });
    assert.equal(plan.agents[0]!.cwd, "/Users/me/code/shop");
    assert.equal(plan.agents[1]!.cwd, null);
  });

  it("takes full paths only as a session's folder", () => {
    assert.equal(agentCwd("C:\\code\\shop", "cwd"), "C:\\code\\shop");
    assert.equal(agentCwd("\\\\server\\share", "cwd"), "\\\\server\\share");
    assert.equal(agentCwd(undefined, "cwd"), null);
    assert.throws(() => agentCwd("code/shop", "cwd"), /full path/);
    assert.throws(() => agentCwd("~/code", "cwd"), /full path/);
    assert.throws(() => agentCwd("/code\nrm", "cwd"), /control characters/);
    assert.throws(() => agentCwd(42, "cwd"), /must be a string/);
  });

  it("takes palette names or hex colours only", () => {
    assert.equal(agentColor("#ff0000"), "#ff0000");
    assert.equal(agentColor(undefined), null);
    assert.throws(() => agentColor("url(x)"));
  });
});
