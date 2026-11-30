#!/usr/bin/env node
/** The `howbook` command. */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";
import * as exporter from "./server/export";
import * as share from "./server/share";
import * as server from "./server/index";
import * as sessions from "./server/sessions";
import * as skill from "./server/skill";
import * as store from "./server/store";

/** Set by the build (tsup.config.ts); absent when run from source. */
declare const __HOWBOOK_VERSION__: string | undefined;

const HELP = `HowBook: understand how anything works, with diagrams that move.

Usage
  howbook                              open the app (library)
  howbook <anything>                   a playable diagram you can grow into a book. It reads what you give it:
                                         a question             "how does OAuth PKCE work" (researches the web)
                                         a GitHub repo or path  github.com/sindresorhus/p-limit, ./my-app
                                         an article or PDF      https://…, paper.pdf
                                         an agent session log   ~/.claude/projects/…/<id>.jsonl
  howbook session [file|latest|current] ["focus"]  how a Claude Code, Codex or Copilot session built it
                                         (latest: the newest session started in this folder;
                                          current: the agent session this runs inside)
  howbook repo [path] ["focus"]        a code repository and how it was built
  howbook text notes.md ["focus"]      your own text
  howbook flow --mermaid diagram.mmd   animate a Mermaid diagram (no AI needed)
  howbook flow --trace session.har     replay a real request (HAR / OpenTelemetry / Jaeger JSON)
  howbook export <id> [-o file]        save a book or diagram as one HTML file to share
  howbook skill install [agent]        add /howbook to Claude Code, Codex and Copilot CLI
  howbook skill remove [agent]         take it out again (agent: claude, codex or copilot)

Options
  --full         write the whole book now (default: the opening diagram; grow it in the app)
  --level beginner|intermediate|expert   (default intermediate)
  --lang  auto|English|中文|...           (default auto: the language you write in)
  --length short|standard|deep           (books; default standard)
  --provider claude-cli|codex-cli|copilot-cli|anthropic|openai
  --no-web       do not research the web
  --port <n>     (default ${server.DEFAULT_PORT})
  --no-open      do not open the browser (or set HOWBOOK_NO_OPEN=1)
  --detach       keep HowBook running in the background and return at once (for agents and scripts)
  --wait         wait until it is written and print where it is (for scripts)
`;

/** Poll interval for --wait: progress is shown about every two seconds. */
const WAIT_POLL_MS = 2000;
/** How long to wait for a server that is starting elsewhere to answer. */
const PING_TIMEOUT_MS = 1500;
/** A background server answers in about a second; allow for a slow disk or a cold npx cache. */
const DETACHED_START_TIMEOUT_MS = 20_000;
/** How often to check whether the background server is up. */
const DETACHED_POLL_MS = 200;

function openBrowser(target: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", target] : [target];
  childProcess.spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

async function ping(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/providers`, { signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

const GITHUB_REPO = /^(https?:\/\/)?(www\.)?github\.com\/[\w.-]+\/[\w.-]+\/?$/i;
const LINK = /^https?:\/\/\S+$/i;

/** What to make from one argument, the same way the app's box reads it: a repo, a link, a file, a session or a question. */
function bodyFor(input: string): Record<string, unknown> {
  const t = input.trim();
  if (GITHUB_REPO.test(t)) return { mode: "repo", repoRoot: t };
  if (LINK.test(t)) return { mode: "text", url: t };
  const local = path.resolve(expandHome(t));
  if (!t.includes("\n") && fs.existsSync(local)) {
    if (fs.statSync(local).isDirectory()) return { mode: "repo", repoRoot: local };
    if (/\.jsonl$/i.test(local)) return { mode: "session", sessionFile: local };
    if (/\.pdf$/i.test(local)) return { mode: "text", pdf: { name: path.basename(local), data: fs.readFileSync(local).toString("base64") } };
    return { mode: "text", material: fs.readFileSync(local, "utf8") };
  }
  return { mode: "topic", prompt: t };
}

/** The newest agent session started in this folder, or anywhere when there is none here. */
async function latestSession(base: string): Promise<string> {
  for (const query of [`?cwd=${encodeURIComponent(process.cwd())}`, ""]) {
    const res = await fetch(`${base}/api/sessions${query}`);
    const { sessions } = (await res.json()) as { sessions: { file: string }[] };
    if (sessions[0]) return sessions[0].file;
  }
  throw new Error("No Claude Code, Codex or Copilot sessions found on this computer.");
}

/** Starts `howbook serve` as its own background process, logging to ~/.howbook/server.log, and waits until it answers. */
async function startDetached(base: string, port: number): Promise<void> {
  const log = path.join(store.home(), "server.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, "a");
  const child = childProcess.spawn(process.execPath, [...process.execArgv, process.argv[1]!, "serve", "--no-open", "--port", String(port)], {
    detached: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, HOWBOOK_PORT: String(port) },
  });
  child.unref();
  fs.closeSync(out);
  const deadline = Date.now() + DETACHED_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await ping(base)) return;
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, DETACHED_POLL_MS));
  }
  throw new Error(`HowBook did not start in the background; see ${log}`);
}

/** Uses a HowBook already running on the port, or starts one: in this process, or in the background with --detach. */
async function ensureServer(port: number, detach: boolean): Promise<{ base: string; owned: boolean }> {
  const base = `http://localhost:${port}`;
  if (await ping(base)) return { base, owned: false };
  if (detach) {
    await startDetached(base, port);
    return { base, owned: false };
  }
  const started = await server.start(port);
  return { base: started.url, owned: true };
}

async function post(base: string, route: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.error ?? res.statusText));
  return data;
}

function expandHome(p: string): string {
  return path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()));
}

async function waitFor(base: string, kind: "books" | "flows", id: string): Promise<boolean> {
  let shown = 0;
  for (;;) {
    const res = await fetch(`${base}/api/${kind}/${id}`);
    const data = (await res.json()) as { book?: { status: string; progress: { text: string }[]; error?: string }; flow?: { status: string; progress: { text: string }[]; error?: string } };
    const doc = data.book ?? data.flow!;
    for (const p of doc.progress.slice(shown)) console.error(`  ${p.text}`);
    shown = doc.progress.length;
    if (doc.status === "ready") return !doc.error;
    if (doc.status === "error") {
      console.error(`Failed: ${doc.error ?? "unknown error"}`);
      return false;
    }
    await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
  }
}

async function main(): Promise<number> {
  const { values, positionals } = util.parseArgs({
    allowPositionals: true,
    options: {
      level: { type: "string" },
      lang: { type: "string" },
      length: { type: "string" },
      provider: { type: "string" },
      "no-web": { type: "boolean" },
      port: { type: "string" },
      "no-open": { type: "boolean" },
      detach: { type: "boolean" },
      wait: { type: "boolean" },
      full: { type: "boolean" },
      mermaid: { type: "string" },
      trace: { type: "string" },
      output: { type: "string", short: "o" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    console.log(typeof __HOWBOOK_VERSION__ === "string" ? __HOWBOOK_VERSION__ : (process.env.npm_package_version ?? "dev"));
    return 0;
  }
  const port = Number(values.port ?? process.env.HOWBOOK_PORT ?? server.DEFAULT_PORT);
  const [command, ...rest] = positionals;
  const common = { level: values.level, language: values.lang, provider: values.provider, web: values["no-web"] ? false : undefined, depth: values.full ? "full" : undefined, length: values.length };

  if (command === "export") {
    const id = rest[0];
    if (!id) throw new Error("Usage: howbook export <id> [-o file]");
    const book = id.startsWith("flow-") ? undefined : store.get(id);
    const flow = book ? undefined : store.flows.get(id);
    if (!book && !flow) throw new Error(`Nothing with id ${id}.`);
    // The same private-by-default export as Share: no notes, tags, questions, local paths or keys.
    const html = book ? share.shareHtml(book) : exporter.exportHtml({ kind: "flow", flow: share.shareableFlow(flow!) });
    const out = values.output ?? exporter.fileName(book?.title ?? flow!.title);
    fs.writeFileSync(out, html);
    console.log(path.resolve(out));
    return 0;
  }

  if (command === "skill") return skillCommand(rest);

  const { base, owned } = await ensureServer(port, !!values.detach && command !== "serve");
  let route = "/";
  let item: { kind: "books" | "flows"; id: string } | undefined;

  if (command === "flow") {
    let body: Record<string, unknown>;
    if (values.mermaid) body = { kind: "mermaid", text: fs.readFileSync(values.mermaid, "utf8") };
    else if (values.trace) body = { kind: "trace", text: fs.readFileSync(values.trace, "utf8") };
    else if (rest.length) body = { kind: "ai", text: rest.join(" "), ...common };
    else throw new Error('Usage: howbook flow "question" | --mermaid file | --trace file');
    const { flow } = (await post(base, "/api/flows", body)) as { flow: { id: string } };
    item = { kind: "flows", id: flow.id };
    route = `/flow/${flow.id}`;
  } else if (command === "session") {
    const which = rest[0] ?? "latest";
    const file = which === "current" ? (sessions.currentSession() ?? (await latestSession(base))) : which === "latest" ? await latestSession(base) : path.resolve(expandHome(which));
    const { book } = (await post(base, "/api/books", { mode: "session", sessionFile: file, prompt: rest.slice(1).join(" "), ...common })) as { book: { id: string } };
    item = { kind: "books", id: book.id };
  } else if (command === "repo") {
    const arg = rest[0] ?? ".";
    const root = GITHUB_REPO.test(arg.trim()) ? arg.trim() : expandHome(arg);
    const { book } = (await post(base, "/api/books", { mode: "repo", repoRoot: root, prompt: rest.slice(1).join(" "), ...common })) as { book: { id: string } };
    item = { kind: "books", id: book.id };
  } else if (command === "text") {
    if (!rest[0]) throw new Error("Usage: howbook text <file> [focus]");
    const material = fs.readFileSync(rest[0], "utf8");
    const { book } = (await post(base, "/api/books", { mode: "text", material, prompt: rest.slice(1).join(" "), ...common })) as { book: { id: string } };
    item = { kind: "books", id: book.id };
  } else if (command && command !== "serve") {
    const { book } = (await post(base, "/api/books", { ...bodyFor(positionals.join(" ")), ...common })) as { book: { id: string } };
    item = { kind: "books", id: book.id };
  }
  if (item?.kind === "books") route = `/book/${item.id}`;

  if (values.wait && item) {
    console.error(`Writing ${item.id}…`);
    const ok = await waitFor(base, item.kind, item.id);
    console.log(`${base}${route}`);
    return ok ? 0 : 1;
  }
  console.log(`HowBook: ${base}${route}`);
  if (!values["no-open"] && process.env.HOWBOOK_NO_OPEN !== "1") openBrowser(`${base}${route}`);
  if (!owned) return 0;
  console.error("Press Ctrl+C to stop.");
  await new Promise(() => undefined);
  return 0;
}

const SKILL_STATUS: Record<skill.SkillResult["status"], string> = {
  installed: "added",
  updated: "updated",
  unchanged: "already there",
  removed: "removed",
  absent: "not installed",
  "no-agent": "skipped, not on this computer",
};

/** `howbook skill install|remove [claude|codex|copilot]`. */
function skillCommand(args: string[]): number {
  const [action, agent] = args;
  if (action !== "install" && action !== "remove") throw new Error("Usage: howbook skill install|remove [claude|codex|copilot]");
  if (agent && !sessions.AGENTS.includes(agent as sessions.Agent)) throw new Error(`Unknown agent "${agent}": use claude, codex or copilot.`);
  const agents = agent ? [agent as sessions.Agent] : undefined;
  const results = action === "install" ? skill.install({ agents }) : skill.remove({ agents });
  for (const r of results) console.log(`  ${sessions.AGENT_LABEL[r.agent].padEnd(12)} ${SKILL_STATUS[r.status]}${r.status === "no-agent" || r.status === "absent" ? "" : `  ${r.file}`}`);
  if (action === "install" && results.some((r) => r.status !== "no-agent")) console.log("\nIn a session, type /howbook (Codex: $howbook) to see how that session built it.");
  if (action === "install" && results.every((r) => r.status === "no-agent")) {
    console.error("No Claude Code, Codex or Copilot CLI found (looked for ~/.claude, ~/.codex and ~/.copilot).");
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`howbook: ${(e as Error).message}`);
    process.exit(1);
  },
);
