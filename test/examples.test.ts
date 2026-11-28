import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";

const { describe, it, expect, beforeAll } = vitest;

let examples: typeof import("../src/server/examples");
let store: typeof import("../src/server/store");

const FLOW = {
  kind: "flow",
  description: "A tiny one.",
  flow: {
    id: "orig",
    schemaVersion: 1,
    origin: "json",
    title: "Ping",
    status: "ready",
    scene: {
      id: "s",
      title: "Ping",
      layout: "sequence",
      actors: [
        { id: "a", label: "A", kind: "client" },
        { id: "b", label: "B", kind: "server" },
      ],
      steps: [{ id: "1", from: "a", to: "b", kind: "request", label: "ping", narration: "A pings B." }],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
};

function folder(files: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-ex-"));
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof data === "string" ? data : JSON.stringify(data));
  return dir;
}

beforeAll(async () => {
  process.env.HOWBOOK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-test-"));
  examples = await import("../src/server/examples");
  store = await import("../src/server/store");
});

describe("examples", () => {
  it("lists nothing for an empty or missing folder", () => {
    expect(examples.list(folder({}))).toEqual([]);
    expect(examples.list(path.join(os.tmpdir(), "no-such-howbook-dir"))).toEqual([]);
  });

  it("lists a single example and skips broken files", () => {
    const dir = folder({ "ping.json": FLOW, "broken.json": "{", "Bad Name.json": FLOW });
    expect(examples.list(dir)).toEqual([{ name: "ping", kind: "flow", title: "Ping", description: "A tiny one." }]);
  });

  it("sorts by order, then by name", () => {
    const dir = folder({ "a.json": FLOW, "b.json": { ...FLOW, order: 2 }, "c.json": { ...FLOW, order: 1 } });
    expect(examples.list(dir).map((e) => e.name)).toEqual(["c", "b", "a"]);
  });

  it("opens a copy under a new id and refuses unknown names", () => {
    const dir = folder({ "ping.json": FLOW });
    const opened = examples.open("ping", dir);
    expect(opened.kind).toBe("flow");
    expect(opened.id).not.toBe("orig");
    expect(store.flows.get(opened.id)?.scene?.steps).toHaveLength(1);
    expect(() => examples.open("../ping", dir)).toThrow("No such example.");
    expect(() => examples.open("nope", dir)).toThrow("No such example.");
  });
});
