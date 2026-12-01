/**
 * What HowBook gathers about a repository before the model reads it: the file
 * tree, README, manifests, git history, and coding-agent sessions run in it.
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as util from "node:util";
import * as repoTools from "../repoTools";
import * as sessions from "../sessions";

/** Paths shown in the tree; the model can list more with its tools. */
export const TREE_PATHS = 400;
/** README lines included up front: enough for the pitch and the quick start. */
export const README_LINES = 160;
/** Commits included: enough to see the arc of a small project. */
export const GIT_COMMITS = 80;
/** Agent sessions summarized; older ones add little. */
export const MAX_SESSIONS = 25;
/** Each agent keeps every session in one tree; only the newest files are checked for this repo. */
export const SESSION_FILES_SCANNED = 600;

const MANIFESTS = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "requirements.txt", "Gemfile", "pom.xml", "build.gradle", "composer.json", "Package.swift"];

export type AgentSession = sessions.SessionInfo;

export interface RepoContext {
  name: string;
  head?: string;
  files: string[];
  readme?: string;
  manifests: { file: string; text: string }[];
  commits: string[];
  sessions: AgentSession[];
}

const execFile = util.promisify(childProcess.execFile);

async function git(root: string, args: string[]): Promise<string | undefined> {
  try {
    return (await execFile("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
  } catch {
    return undefined;
  }
}

/**
 * Gathers the repository context. Asynchronous throughout: on a busy machine git and the agents'
 * session logs can take minutes, and the server must keep answering meanwhile.
 *
 * @param root - An existing directory (a git repository or a plain folder).
 * @throws Error when root is not a directory.
 */
export async function scan(root: string): Promise<RepoContext> {
  if (!fs.statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
  const files = await repoTools.listFilesAsync(root);
  const readmeFile = files.find((f) => /^readme(\.[a-z]+)?$/i.test(f));
  const readme = readmeFile ? repoTools.readLines(root, readmeFile, 1, README_LINES) : undefined;
  const manifests = MANIFESTS.filter((m) => files.includes(m)).map((file) => ({
    file,
    text: repoTools.readLines(root, file, 1, 80),
  }));
  const log = await git(root, ["log", `-n${GIT_COMMITS}`, "--date=short", "--pretty=format:%h %ad %s"]);
  return {
    name: path.basename(path.resolve(root)),
    head: await headOf(root),
    files,
    readme,
    manifests,
    commits: log ? log.split("\n") : [],
    // Any session with a real prompt counts here: even short ones show how the repo was asked for.
    sessions: await sessions.listSessionsAsync({ cwd: root, scanned: SESSION_FILES_SCANNED, minSteps: 1, limit: MAX_SESSIONS }),
  };
}

/** The repository's current commit, short; undefined outside git. */
export function headOf(root: string): Promise<string | undefined> {
  return git(root, ["rev-parse", "--short", "HEAD"]);
}

/** The context as prompt text. */
export function render(ctx: RepoContext): string {
  const parts: string[] = [];
  const shown = ctx.files.slice(0, TREE_PATHS);
  parts.push(`FILES (${ctx.files.length}${ctx.files.length > shown.length ? `, first ${shown.length} shown` : ""}):\n${shown.join("\n")}`);
  if (ctx.readme) parts.push(`README:\n${ctx.readme}`);
  for (const m of ctx.manifests) parts.push(`${m.file}:\n${m.text}`);
  if (ctx.commits.length) parts.push(`GIT HISTORY (newest first, ${ctx.commits.length} commits):\n${ctx.commits.join("\n")}`);
  if (ctx.sessions.length) {
    parts.push(
      `CODING-AGENT SESSIONS IN THIS REPO (newest first; how the AI was asked to build it):\n${ctx.sessions
        .map((s) => `- ${s.startedAt.slice(0, 10)} ${sessions.AGENT_LABEL[s.agent]}, ${s.prompts} prompt(s): ${s.title.replace(/\s+/g, " ")}`)
        .join("\n")}`,
    );
  }
  return parts.join("\n\n");
}
