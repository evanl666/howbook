#!/usr/bin/env node
/** The `howbook` command. */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as util from "node:util";
import * as exporter from "./server/export";
import * as server from "./server/index";
import * as store from "./server/store";

const HELP = `HowBook: understand how anything works, with diagrams that move.

Usage
  howbook                          open the app (library)
  howbook "how does OAuth PKCE work"   write a book about a topic
  howbook flow "how a DNS lookup works"  one animated diagram (Flow)
  howbook flow --mermaid diagram.mmd     animate a Mermaid diagram (no AI needed)
  howbook flow --trace session.har       replay a real request (HAR / OpenTelemetry / Jaeger JSON)
  howbook repo [path] ["focus"]    a book about a code repository and how it was built
  howbook text notes.md ["focus"]  a book from your own text
  howbook export <id> [-o file]    save a book or flow as one HTML file

Options
  --level beginner|intermediate|expert   (default intermediate)
  --lang  auto|English|中文|...           (default auto: the language you write in)
  --length short|standard|deep           (books; default standard)
  --provider claude-cli|codex-cli|anthropic|openai
  --no-web       do not research the web
  --port <n>     (default ${server.DEFAULT_PORT})
  --no-open      do not open the browser
  --wait         wait until it is written and print where it is (for scripts)
`;

/** Poll interval for --wait: progress is shown about every two seconds. */
const WAIT_POLL_MS = 2000;
/** How long to wait for a server that is starting elsewhere to answer. */
const PING_TIMEOUT_MS = 1500;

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

/** Uses a HowBook already running on the port, or starts one in this process. */
async function ensureServer(port: number): Promise<{ base: string; owned: boolean }> {
  const base = `http://localhost:${port}`;
  if (await ping(base)) return { base, owned: false };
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
      wait: { type: "boolean" },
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
    console.log(process.env.npm_package_version ?? "howbook");
    return 0;
  }
  const port = Number(values.port ?? process.env.HOWBOOK_PORT ?? server.DEFAULT_PORT);
  const [command, ...rest] = positionals;
  const common = { level: values.level, language: values.lang, provider: values.provider, web: values["no-web"] ? false : undefined };

  if (command === "export") {
    const id = rest[0];
    if (!id) throw new Error("Usage: howbook export <id> [-o file]");
    const book = id.startsWith("flow-") ? undefined : store.get(id);
    const flow = book ? undefined : store.flows.get(id);
    if (!book && !flow) throw new Error(`Nothing with id ${id}.`);
    const html = book ? exporter.exportHtml({ kind: "book", book }) : exporter.exportHtml({ kind: "flow", flow: flow! });
    const out = values.output ?? exporter.fileName(book?.title ?? flow!.title);
    fs.writeFileSync(out, html);
    console.log(path.resolve(out));
    return 0;
  }

  const { base, owned } = await ensureServer(port);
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
  } else if (command === "repo") {
    const root = expandHome(rest[0] ?? ".");
    const { book } = (await post(base, "/api/books", { mode: "repo", repoRoot: root, prompt: rest.slice(1).join(" "), length: values.length, ...common })) as { book: { id: string } };
    item = { kind: "books", id: book.id };
  } else if (command === "text") {
    if (!rest[0]) throw new Error("Usage: howbook text <file> [focus]");
    const material = fs.readFileSync(rest[0], "utf8");
    const { book } = (await post(base, "/api/books", { mode: "text", material, prompt: rest.slice(1).join(" "), length: values.length, ...common })) as { book: { id: string } };
    item = { kind: "books", id: book.id };
  } else if (command && command !== "serve") {
    const prompt = positionals.join(" ");
    const { book } = (await post(base, "/api/books", { mode: "topic", prompt, length: values.length, ...common })) as { book: { id: string } };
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
  if (!values["no-open"]) openBrowser(`${base}${route}`);
  if (!owned) return 0;
  console.error("Press Ctrl+C to stop.");
  await new Promise(() => undefined);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`howbook: ${(e as Error).message}`);
    process.exit(1);
  },
);
