/**
 * Runs a signed-in local CLI (Claude Code or Codex) as the model, so people who
 * already use one need no API key.
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import * as types from "./types";

/** `--version` should answer at once; past this the CLI is treated as missing. */
const VERSION_CHECK_TIMEOUT_MS = 15_000;
/** Longest activity line, so one long query does not flood the progress feed. */
const MAX_ACTIVITY_CHARS = 90;

function shorten(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_ACTIVITY_CHARS ? `${oneLine.slice(0, MAX_ACTIVITY_CHARS - 1)}…` : oneLine;
}

/** A child environment without markers that make a nested CLI think it runs inside itself. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

function checkVersion(bin: string): Promise<types.Availability> {
  return new Promise((resolve) => {
    childProcess.execFile(bin, ["--version"], { timeout: VERSION_CHECK_TIMEOUT_MS, env: childEnv() }, (err) => {
      if (err) resolve({ ok: false, reason: `${bin} is not installed or not on PATH` });
      else resolve({ ok: true });
    });
  });
}

interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

/** Spawns a CLI, feeds it stdin, streams stdout lines to `onLine`, and enforces the call timeout. */
function run(
  bin: string,
  args: string[],
  input: string,
  cwd: string,
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(bin, args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), types.CALL_TIMEOUT_MS);
    const abort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      stdout += `${line}\n`;
      onLine(line);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new types.ProviderError(`${bin} could not start: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve({ stdout, stderr, code });
    });
    child.stdin.end(input);
  });
}

/** Turns a Claude Code tool call into an activity line, or undefined for tools not worth showing. */
export function claudeActivity(name: string, input: Record<string, unknown>): string | undefined {
  const s = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  switch (name) {
    case "WebSearch":
      return `Searching: ${shorten(s("query"))}`;
    case "WebFetch":
      return `Reading ${shorten(s("url"))}`;
    case "Read":
      return `Reading ${shorten(path.basename(s("file_path")))}`;
    case "Grep":
      return `Searching code for ${shorten(s("pattern"))}`;
    case "Glob":
      return `Listing ${shorten(s("pattern"))}`;
    default:
      return undefined;
  }
}

export class ClaudeCliProvider implements types.Provider {
  id = "claude-cli" as const;
  label = "Claude Code (signed-in CLI)";
  webSearch = true;

  constructor(
    private bin = process.env.HOWBOOK_CLAUDE_BIN ?? "claude",
    private model = process.env.HOWBOOK_CLAUDE_MODEL ?? "sonnet",
  ) {}

  available(): Promise<types.Availability> {
    return checkVersion(this.bin);
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    const tools: string[] = [];
    if (options.tools?.web) tools.push("WebSearch", "WebFetch");
    if (options.tools?.repoRoot) tools.push("Read", "Grep", "Glob");
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      this.model,
      "--system-prompt",
      options.system,
      "--tools",
      tools.join(","),
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ];
    if (tools.length) args.push("--allowedTools", tools.join(","));
    const cwd = options.tools?.repoRoot ?? os.tmpdir();
    let finalText: string | undefined;
    let cost = 0;
    let errorText: string | undefined;
    const result = await run(
      this.bin,
      args,
      options.prompt,
      cwd,
      (line) => {
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (event.type === "assistant") {
          const content = (event.message as { content?: unknown[] } | undefined)?.content ?? [];
          for (const part of content as Array<Record<string, unknown>>) {
            if (part.type === "tool_use") {
              const activity = claudeActivity(String(part.name), (part.input as Record<string, unknown>) ?? {});
              if (activity) options.onActivity?.(activity);
            }
          }
        } else if (event.type === "result") {
          cost = typeof event.total_cost_usd === "number" ? event.total_cost_usd : 0;
          if (event.is_error) errorText = String(event.result ?? "Claude Code reported an error");
          else finalText = typeof event.result === "string" ? event.result : "";
        }
      },
      options.signal,
    );
    if (errorText) throw new types.ProviderError(`Claude Code: ${shorten(errorText)}`);
    if (finalText === undefined) {
      const detail = result.stderr.trim().split("\n").pop() ?? `exit code ${result.code}`;
      throw new types.ProviderError(`Claude Code stopped without an answer: ${shorten(detail)}`);
    }
    return { text: finalText, costUsd: cost };
  }
}

/** Turns a Codex JSONL event into an activity line, or undefined. */
export function codexActivity(event: Record<string, unknown>): string | undefined {
  if (event.type !== "item.started" && event.type !== "item.completed") return undefined;
  const item = (event.item ?? {}) as Record<string, unknown>;
  if (item.type === "web_search" && event.type === "item.started") {
    return `Searching: ${shorten(String(item.query ?? ""))}`;
  }
  if (item.type === "command_execution" && event.type === "item.started") {
    return `Running ${shorten(String(item.command ?? ""))}`;
  }
  return undefined;
}

export class CodexCliProvider implements types.Provider {
  id = "codex-cli" as const;
  label = "Codex (signed-in CLI)";
  webSearch = true;

  constructor(
    private bin = process.env.HOWBOOK_CODEX_BIN ?? "codex",
    private model = process.env.HOWBOOK_CODEX_MODEL,
  ) {}

  available(): Promise<types.Availability> {
    return checkVersion(this.bin);
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-codex-"));
    const outFile = path.join(outDir, "answer.txt");
    const args: string[] = [];
    if (options.tools?.web) args.push("--search");
    args.push("exec", "--json", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-o", outFile);
    if (this.model) args.push("-m", this.model);
    const cwd = options.tools?.repoRoot ?? outDir;
    args.push("-C", cwd, "-");
    const prompt = `${options.system}\n\n---\n\n${options.prompt}`;
    try {
      const result = await run(
        this.bin,
        args,
        prompt,
        cwd,
        (line) => {
          try {
            const activity = codexActivity(JSON.parse(line));
            if (activity) options.onActivity?.(activity);
          } catch {
            // Non-JSON lines are banners; nothing to show.
          }
        },
        options.signal,
      );
      if (!fs.existsSync(outFile)) {
        const detail = result.stderr.trim().split("\n").pop() ?? `exit code ${result.code}`;
        throw new types.ProviderError(`Codex stopped without an answer: ${shorten(detail)}`);
      }
      return { text: fs.readFileSync(outFile, "utf8"), costUsd: 0 };
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
}
