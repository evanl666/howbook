/**
 * `howbook skill install`: puts the /howbook skill into each coding agent on
 * this computer (Claude Code, Codex, Copilot CLI), so typing /howbook in a
 * session turns that session into a walkthrough.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as url from "node:url";
import * as sessions from "./sessions";

export const SKILL_NAME = "howbook";

/** The skill shipped with the package: plugin/skills/howbook/SKILL.md, one folder above src/ and dist/. */
export function bundledSkill(): string {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  for (const up of ["..", "../.."]) {
    const file = path.join(here, up, "plugin", "skills", SKILL_NAME, "SKILL.md");
    if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  }
  throw new Error("The /howbook skill is missing from this install of HowBook.");
}

export interface SkillTarget {
  agent: sessions.Agent;
  /** The agent's home folder; the agent counts as installed when it exists. */
  home: string;
  /** Where the skill's SKILL.md goes. */
  file: string;
}

/** Where each agent reads personal skills from: <home>/skills/<name>/SKILL.md for all three. */
export function targets(homes: sessions.Homes = sessions.defaultHomes()): SkillTarget[] {
  return sessions.AGENTS.map((agent) => ({ agent, home: homes[agent], file: path.join(homes[agent], "skills", SKILL_NAME, "SKILL.md") }));
}

export interface SkillResult {
  agent: sessions.Agent;
  file: string;
  status: "installed" | "updated" | "unchanged" | "removed" | "absent" | "no-agent";
}

/**
 * Writes the skill for every agent whose home folder exists (or only the ones asked for).
 *
 * @param options.agents - Agents to install for; default all that are on this computer.
 * @param options.homes - Where the agents live (tests point this at temp folders).
 * @param options.text - The SKILL.md text (default the bundled one).
 */
export function install(options: { agents?: sessions.Agent[]; homes?: sessions.Homes; text?: string } = {}): SkillResult[] {
  const text = options.text ?? bundledSkill();
  return targets(options.homes)
    .filter((t) => !options.agents || options.agents.includes(t.agent))
    .map((t) => {
      if (!fs.existsSync(t.home)) return { agent: t.agent, file: t.file, status: "no-agent" as const };
      const before = fs.existsSync(t.file) ? fs.readFileSync(t.file, "utf8") : undefined;
      if (before === text) return { agent: t.agent, file: t.file, status: "unchanged" as const };
      fs.mkdirSync(path.dirname(t.file), { recursive: true });
      fs.writeFileSync(t.file, text);
      return { agent: t.agent, file: t.file, status: before === undefined ? ("installed" as const) : ("updated" as const) };
    });
}

/** Removes the skill folders this command wrote; leaves a different skill of the same name alone. */
export function remove(options: { agents?: sessions.Agent[]; homes?: sessions.Homes } = {}): SkillResult[] {
  return targets(options.homes)
    .filter((t) => !options.agents || options.agents.includes(t.agent))
    .map((t) => {
      const ours = fs.existsSync(t.file) && /^name:\s*howbook\s*$/m.test(fs.readFileSync(t.file, "utf8"));
      if (!ours) return { agent: t.agent, file: t.file, status: "absent" as const };
      fs.rmSync(path.dirname(t.file), { recursive: true, force: true });
      return { agent: t.agent, file: t.file, status: "removed" as const };
    });
}
