/**
 * Read-only access to a repository for models that cannot read files
 * themselves (the HTTP API providers), and for the pipeline's own scanning.
 * Every path is resolved inside the root; nothing outside it is readable.
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as util from "node:util";

/** Listing more files than this costs tokens without helping the model choose. */
export const MAX_LISTED_FILES = 1500;
/** One read returns at most this many lines, so one file cannot fill the context. */
export const MAX_READ_LINES = 400;
/** A grep returns at most this many matching lines. */
export const MAX_GREP_MATCHES = 80;
/** Files larger than this are skipped by grep and refused by read (likely generated or binary). */
export const MAX_FILE_BYTES = 512 * 1024;

const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "__pycache__", ".venv", "venv", "target", ".turbo", "coverage"]);
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|mov|wasm|so|dylib|dll|exe|lock|sqlite|db|bin)$/i;

/**
 * Resolves a repository-relative path, refusing anything that escapes the root.
 *
 * @throws Error when the path leaves the root.
 */
export function resolveInside(root: string, rel: string): string {
  const base = path.resolve(root);
  const full = path.resolve(base, rel.replace(/^\/+/, ""));
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`path outside the repository: ${rel}`);
  let real: string;
  try {
    real = fs.realpathSync(full);
  } catch {
    return full;
  }
  const realBase = fs.realpathSync(base);
  if (real !== realBase && !real.startsWith(realBase + path.sep)) throw new Error(`path outside the repository: ${rel}`);
  return full;
}

function walk(root: string, dir: string, out: string[]): void {
  if (out.length >= MAX_LISTED_FILES) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= MAX_LISTED_FILES) return;
    if (entry.name.startsWith(".") && entry.name !== ".github") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) walk(root, full, out);
    } else if (entry.isFile()) {
      out.push(path.relative(root, full));
    }
  }
}

/**
 * Lists the repository's text files: `git ls-files` when it is a git checkout,
 * otherwise a directory walk that skips dependency and build folders.
 *
 * @returns Relative paths, at most MAX_LISTED_FILES; `[]` for an empty folder.
 */
export function listFiles(root: string): string[] {
  let files: string[];
  try {
    files = childProcess
      .execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 })
      .split("\n")
      .filter(Boolean);
  } catch {
    files = [];
    walk(root, root, files);
  }
  return files.filter((f) => !BINARY_EXT.test(f)).slice(0, MAX_LISTED_FILES);
}

/** `listFiles` without holding the server while git runs. */
export async function listFilesAsync(root: string): Promise<string[]> {
  let files: string[];
  try {
    const { stdout } = await util.promisify(childProcess.execFile)("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    files = stdout.split("\n").filter(Boolean);
  } catch {
    files = [];
    walk(root, root, files);
  }
  return files.filter((f) => !BINARY_EXT.test(f)).slice(0, MAX_LISTED_FILES);
}

/** Number of lines in a repository file, or undefined when it does not exist or is not readable text. */
export function lineCount(root: string, rel: string): number | undefined {
  try {
    const full = resolveInside(root, rel);
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
    return fs.readFileSync(full, "utf8").split("\n").length;
  } catch {
    return undefined;
  }
}

/**
 * Reads lines of a repository file, 1-based and inclusive.
 *
 * @returns The lines joined with newlines; an empty string for an empty file.
 * @throws Error when the file is missing, too large, or outside the root.
 */
export function readLines(root: string, rel: string, start = 1, end = start + MAX_READ_LINES - 1): string {
  const full = resolveInside(root, rel);
  const stat = fs.statSync(full);
  if (stat.size > MAX_FILE_BYTES) throw new Error(`${rel} is too large to read`);
  const lines = fs.readFileSync(full, "utf8").split("\n");
  const from = Math.max(1, start);
  const to = Math.min(lines.length, end, from + MAX_READ_LINES - 1);
  return lines.slice(from - 1, to).join("\n");
}

/** One grep hit. */
export interface GrepHit {
  file: string;
  line: number;
  text: string;
}

/**
 * Searches repository text files for a regular expression (case-insensitive).
 *
 * @returns At most MAX_GREP_MATCHES hits; `[]` when nothing matches or the pattern is invalid.
 */
export function grep(root: string, pattern: string): GrepHit[] {
  let re: RegExp;
  try {
    re = new RegExp(pattern, "i");
  } catch {
    return [];
  }
  const hits: GrepHit[] = [];
  for (const file of listFiles(root)) {
    if (hits.length >= MAX_GREP_MATCHES) break;
    let text: string;
    try {
      const full = resolveInside(root, file);
      if (fs.statSync(full).size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length && hits.length < MAX_GREP_MATCHES; i++) {
      const line = lines[i] ?? "";
      if (re.test(line)) hits.push({ file, line: i + 1, text: line.slice(0, 200) });
    }
  }
  return hits;
}

/** Tool definitions the API providers expose to the model, in a provider-neutral shape. */
export const REPO_TOOLS = [
  {
    name: "list_files",
    description: "List the repository's files (relative paths).",
    parameters: { type: "object", properties: {}, required: [] as string[] },
  },
  {
    name: "read_file",
    description: `Read lines of a repository file (1-based, inclusive, at most ${MAX_READ_LINES} lines per call).`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        start_line: { type: "integer" },
        end_line: { type: "integer" },
      },
      required: ["path"],
    },
  },
  {
    name: "grep",
    description: "Search the repository's files for a regular expression; returns file:line: text.",
    parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
  },
];

/**
 * Runs one repository tool call for a model and returns its text result. Errors
 * come back as text so the model can correct itself.
 */
export function runRepoTool(root: string, name: string, input: Record<string, unknown>): string {
  try {
    if (name === "list_files") return listFiles(root).join("\n") || "(no files)";
    if (name === "read_file") {
      const start = typeof input.start_line === "number" ? input.start_line : 1;
      const end = typeof input.end_line === "number" ? input.end_line : start + MAX_READ_LINES - 1;
      const text = readLines(root, String(input.path ?? ""), start, end);
      return text
        .split("\n")
        .map((l, i) => `${start + i}\t${l}`)
        .join("\n");
    }
    if (name === "grep") {
      const hits = grep(root, String(input.pattern ?? ""));
      return hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join("\n") || "(no matches)";
    }
    return `unknown tool ${name}`;
  } catch (err) {
    return `error: ${(err as Error).message}`;
  }
}
