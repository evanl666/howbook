import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";
import * as sessions from "../src/server/sessions";
import * as skill from "../src/server/skill";

const { describe, it, expect } = vitest;

function tempHomes(present: sessions.Agent[] = ["claude", "codex", "copilot"]): sessions.Homes {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-agents-"));
  const homes = { claude: path.join(root, ".claude"), codex: path.join(root, ".codex"), copilot: path.join(root, ".copilot") };
  for (const a of present) fs.mkdirSync(homes[a], { recursive: true });
  return homes;
}

function write(file: string, mtimeSec: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}\n");
  fs.utimesSync(file, mtimeSec, mtimeSec);
  return file;
}

describe("currentSession", () => {
  const CLAUDE_ID = "ca0c4a05-2400-495c-9d6c-f75426283af0";
  const CODEX_ID = "01a22a35-9a92-7442-9f54-9ac3263065ae";
  const COPILOT_ID = "11bcf2f9-60c4-4edd-9793-df0d40232237";

  function logs(homes: sessions.Homes) {
    return {
      claude: write(path.join(homes.claude, "projects", "-Users-me-app", `${CLAUDE_ID}.jsonl`), 1000),
      claudeOther: write(path.join(homes.claude, "projects", "-Users-me-app", "aaaaaaaa-0000-0000-0000-000000000000.jsonl"), 5000),
      codex: write(path.join(homes.codex, "sessions", "2026", "11", "29", `rollout-2026-11-29T10-00-00-${CODEX_ID}.jsonl`), 2000),
      copilot: write(path.join(homes.copilot, "session-state", COPILOT_ID, "events.jsonl"), 3000),
    };
  }

  it("finds the log the agent names in the environment", () => {
    const homes = tempHomes();
    const f = logs(homes);
    expect(sessions.currentSession({ CLAUDE_CODE_SESSION_ID: CLAUDE_ID }, homes)).toBe(f.claude);
    expect(sessions.currentSession({ CODEX_THREAD_ID: CODEX_ID }, homes)).toBe(f.codex);
    expect(sessions.currentSession({ COPILOT_AGENT_SESSION_ID: COPILOT_ID }, homes)).toBe(f.copilot);
  });

  it("picks the most recently written one when agents are nested", () => {
    const homes = tempHomes();
    const f = logs(homes);
    expect(sessions.currentSession({ CLAUDE_CODE_SESSION_ID: CLAUDE_ID, CODEX_THREAD_ID: CODEX_ID }, homes)).toBe(f.codex);
    expect(sessions.currentSession({ CLAUDE_CODE_SESSION_ID: CLAUDE_ID, CODEX_THREAD_ID: CODEX_ID, COPILOT_AGENT_SESSION_ID: COPILOT_ID }, homes)).toBe(f.copilot);
  });

  it("returns undefined outside an agent, or when the named log is not there", () => {
    const homes = tempHomes();
    logs(homes);
    expect(sessions.currentSession({}, homes)).toBeUndefined();
    expect(sessions.currentSession({ CLAUDE_CODE_SESSION_ID: "ffffffff-ffff-ffff-ffff-ffffffffffff" }, homes)).toBeUndefined();
    expect(sessions.currentSession({ CLAUDE_CODE_SESSION_ID: "../../etc" }, homes)).toBeUndefined();
    expect(sessions.currentSession({ CLAUDE_CODE_SESSION_ID: CLAUDE_ID }, tempHomes([]))).toBeUndefined();
  });
});

describe("skill install", () => {
  it("ships a SKILL.md named howbook with a description", () => {
    const text = skill.bundledSkill();
    expect(text).toMatch(/^---\nname: howbook\ndescription: .+/);
    expect(text).toContain("howbook session current");
  });

  it("installs for the agents on this computer only, then reports it unchanged", () => {
    const homes = tempHomes(["claude", "copilot"]);
    const first = skill.install({ homes, text: "name: howbook\nv1" });
    expect(first.map((r) => [r.agent, r.status])).toEqual([
      ["claude", "installed"],
      ["codex", "no-agent"],
      ["copilot", "installed"],
    ]);
    expect(fs.readFileSync(path.join(homes.claude, "skills", "howbook", "SKILL.md"), "utf8")).toBe("name: howbook\nv1");
    expect(fs.existsSync(path.join(homes.codex, "skills"))).toBe(false);
    expect(skill.install({ homes, text: "name: howbook\nv1" }).map((r) => r.status)).toEqual(["unchanged", "no-agent", "unchanged"]);
    expect(skill.install({ homes, text: "name: howbook\nv2", agents: ["copilot"] }).map((r) => [r.agent, r.status])).toEqual([["copilot", "updated"]]);
  });

  it("removes only a skill it wrote", () => {
    const homes = tempHomes(["claude", "codex"]);
    skill.install({ homes, text: "---\nname: howbook\n---\n", agents: ["claude"] });
    const foreign = write(path.join(homes.codex, "skills", "howbook", "SKILL.md"), 1000);
    fs.writeFileSync(foreign, "---\nname: someone-elses\n---\n");
    expect(skill.remove({ homes }).map((r) => [r.agent, r.status])).toEqual([
      ["claude", "removed"],
      ["codex", "absent"],
      ["copilot", "absent"],
    ]);
    expect(fs.existsSync(path.join(homes.claude, "skills", "howbook"))).toBe(false);
    expect(fs.existsSync(foreign)).toBe(true);
  });

  it("keeps every plugin manifest at the package's version", () => {
    const root = path.join(__dirname, "..");
    const read = (f: string) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
    const version = read("package.json").version;
    expect(read("plugin/plugin.json").version).toBe(version);
    expect(read("plugin/.claude-plugin/plugin.json").version).toBe(version);
    expect(read(".github/plugin/marketplace.json").plugins[0].version).toBe(version);
  });
});
