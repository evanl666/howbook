/**
 * Bundled examples: finished flows and books that open instantly with no model,
 * so a new user sees what HowBook makes in the first ten seconds.
 *
 * Each `examples/<name>.json` holds `{kind: "flow", flow}` or `{kind: "book", book}`
 * (the same shape an export inlines), plus an optional one-line `description`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as url from "node:url";
import * as schema from "../shared/schema";
import * as blocks from "./pipeline/blocks";
import * as store from "./store";

export interface ExampleInfo {
  name: string;
  kind: "flow" | "book";
  title: string;
  description: string;
  /** For a walkthrough of a coding-agent session: which agent. */
  agent?: schema.AgentKind;
}

/** `order` sorts the gallery (lowest first); examples without one come last, by name. */
type ExampleFile = ({ kind: "flow"; flow: unknown } | { kind: "book"; book: unknown }) & { description?: string; order?: number };

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The examples folder, next to the bundle (npm) or at the repo root (source). */
export function examplesDir(): string | undefined {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  return [path.join(here, "..", "examples"), path.join(here, "..", "..", "examples")].find((p) => fs.existsSync(p));
}

function read(dir: string, name: string): ExampleFile | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8")) as ExampleFile;
  } catch {
    return undefined;
  }
}

/**
 * Lists the bundled examples by their `order`, then by name.
 *
 * @param dir - Folder to read; defaults to the bundled one. A missing folder gives an empty list.
 */
export function list(dir = examplesDir()): ExampleInfo[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const out: (ExampleInfo & { order: number })[] = [];
  for (const file of fs.readdirSync(dir).sort()) {
    const name = file.replace(/\.json$/, "");
    if (!file.endsWith(".json") || !NAME.test(name)) continue;
    const ex = read(dir, name);
    if (!ex) continue;
    const doc = (ex.kind === "flow" ? ex.flow : ex.book) as { title?: string; subtitle?: string; intro?: string; session?: { agent?: schema.AgentKind } } | undefined;
    if (!doc?.title) continue;
    const fallback = ex.kind === "book" ? doc.subtitle : doc.intro?.split("\n")[0];
    const agent = doc.session?.agent;
    out.push({ name, order: ex.order ?? Number.MAX_SAFE_INTEGER, kind: ex.kind, title: doc.title, description: ex.description ?? fallback ?? "", ...(agent ? { agent } : {}) });
  }
  return out.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)).map(({ order: _order, ...info }) => info);
}

/**
 * Copies an example into the library under a new id, so the reader can take notes on it.
 *
 * @returns Where it went.
 * @throws Error for an unknown or invalid example.
 */
export function open(name: string, dir = examplesDir()): { kind: "flow" | "book"; id: string } {
  if (!dir || !NAME.test(name)) throw new Error("No such example.");
  const ex = read(dir, name);
  if (!ex) throw new Error("No such example.");
  const now = new Date().toISOString();
  if (ex.kind === "flow") {
    const flow = schema.Flow.parse({ ...(ex.flow as object), id: blocks.newId("f"), createdAt: now, updatedAt: now, status: "ready" });
    store.flows.save(flow);
    return { kind: "flow", id: flow.id };
  }
  const book = schema.Book.parse({ ...(ex.book as object), id: blocks.newId("b"), notes: [], threads: [], createdAt: now, updatedAt: now, status: "ready" });
  store.books.save(book);
  return { kind: "book", id: book.id };
}
