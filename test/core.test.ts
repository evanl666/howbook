import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vitest from "vitest";
import * as look from "../src/shared/look";
import * as mermaid from "../src/shared/mermaid";
import * as review from "../src/shared/review";
import * as scene from "../src/shared/scene";
import * as trace from "../src/shared/trace";
import * as jsonExtract from "../src/server/jsonExtract";
import * as blocks from "../src/server/pipeline/blocks";

const { describe, it, expect } = vitest;

describe("mermaid", () => {
  it("turns a sequence diagram with alt/else into a main path and a branch", () => {
    const s = mermaid.parseMermaid(`sequenceDiagram
      title Login
      actor U as User
      participant API
      participant DB as Postgres
      U->>API: POST /login
      API->>DB: SELECT user
      Note over DB: index lookup
      alt password ok
        API-->>U: 200 + cookie
      else wrong password
        API--xU: 401
      end
      U-)API: track event`);
    expect(s.title).toBe("Login");
    expect(s.actors.map((a) => [a.id, a.kind])).toEqual([["U", "user"], ["API", "server"], ["DB", "database"]]);
    expect(s.steps.map((x) => x.label)).toEqual(["POST /login", "SELECT user", "200 + cookie", "track event"]);
    expect(s.steps[1]!.state).toEqual([{ actor: "DB", text: "index lookup" }]);
    expect(s.steps[2]!.kind).toBe("response");
    expect(s.steps[3]!.kind).toBe("async");
    expect(s.branches).toHaveLength(1);
    const b = s.branches![0]!;
    expect(b.forkAfter).toBe("s2");
    expect(b.rejoinAt).toBe("s5");
    expect(b.steps[0]!.kind).toBe("error");
    expect(scene.pathSteps(s, b.id).map((x) => x.label)).toEqual(["POST /login", "SELECT user", "401", "track event"]);
  });

  it("parses a flowchart with labels and chains", () => {
    const s = mermaid.parseMermaid("flowchart LR\n  A[Browser] -->|HTTPS| B(API)\n  B --> C[(Orders DB)] --> D[Cache]");
    expect(s.layout).toBe("flow");
    expect(s.actors.find((a) => a.id === "C")!.kind).toBe("database");
    expect(s.steps.map((x) => [x.from, x.to])).toEqual([["A", "B"], ["B", "C"], ["C", "D"]]);
    expect(s.steps[0]!.label).toBe("HTTPS");
  });

  it("rejects empty and unsupported diagrams", () => {
    expect(() => mermaid.parseMermaid("")).toThrow(mermaid.MermaidError);
    expect(() => mermaid.parseMermaid("pie\n a: 1")).toThrow(/sequenceDiagram/);
    expect(() => mermaid.parseMermaid("sequenceDiagram\nparticipant A")).toThrow(/No messages/);
  });

  it("handles a single message", () => {
    const s = mermaid.parseMermaid("sequenceDiagram\nA->>B: hi");
    expect(s.steps).toHaveLength(1);
    expect(s.title).toBe("A → B");
  });
});

describe("trace", () => {
  it("replays a HAR without assets, with errors marked", () => {
    const har = {
      log: {
        entries: [
          { startedDateTime: "2026-01-01T00:00:00.000Z", time: 120, request: { method: "GET", url: "https://shop.example/" }, response: { status: 200, statusText: "OK", content: { mimeType: "text/html" } } },
          { startedDateTime: "2026-01-01T00:00:00.100Z", time: 5, request: { method: "GET", url: "https://shop.example/logo.png" }, response: { status: 200 } },
          { startedDateTime: "2026-01-01T00:00:00.200Z", time: 340, request: { method: "POST", url: "https://api.shop.example/cart", postData: { text: '{"sku":1}' } }, response: { status: 500, statusText: "Server Error" } },
        ],
      },
    };
    const { scene: s, origin } = trace.traceToScene(har);
    expect(origin).toBe("har");
    expect(s.steps).toHaveLength(4);
    expect(s.steps[2]!.payload).toBe('{"sku":1}');
    expect(s.steps[3]!.kind).toBe("error");
    expect(s.caption).toMatch(/2 of 3/);
  });

  it("replays an OTLP trace as calls between services", () => {
    const span = (id: string, parent: string | undefined, name: string, start: number, end: number, attrs: Record<string, string> = {}) => ({
      spanId: id,
      parentSpanId: parent,
      name,
      startTimeUnixNano: String(start * 1e6),
      endTimeUnixNano: String(end * 1e6),
      attributes: Object.entries(attrs).map(([key, v]) => ({ key, value: { stringValue: v } })),
    });
    const otlp = {
      resourceSpans: [
        { resource: { attributes: [{ key: "service.name", value: { stringValue: "frontend" } }] }, scopeSpans: [{ spans: [span("1", undefined, "GET /checkout", 0, 300, { "http.request.method": "GET", "http.route": "/checkout" })] }] },
        { resource: { attributes: [{ key: "service.name", value: { stringValue: "payments" } }] }, scopeSpans: [{ spans: [span("2", "1", "charge", 20, 200)] }] },
        { resource: { attributes: [{ key: "service.name", value: { stringValue: "postgres" } }] }, scopeSpans: [{ spans: [span("3", "2", "INSERT", 50, 90, { "db.system": "postgresql", "db.statement": "INSERT INTO charges" })] }] },
      ],
    };
    const { scene: s } = trace.traceToScene(otlp);
    expect(s.actors.map((a) => a.label)).toEqual(["Caller", "frontend", "payments", "postgres"]);
    expect(s.actors[3]!.kind).toBe("database");
    expect(s.steps.map((x) => x.id)).toEqual(["in", "c1", "r1", "c2", "r2", "out"]);
    expect(s.steps[0]!.label).toBe("GET /checkout");
    expect(s.steps[3]!.payload).toBe("INSERT INTO charges");
    expect(s.steps[4]!.label).toBe("done in 40 ms");
  });

  it("rejects unknown and empty traces", () => {
    expect(() => trace.traceToScene({ foo: 1 })).toThrow(trace.TraceError);
    expect(() => trace.traceToScene({ log: { entries: [] } })).toThrow(/no requests/);
    expect(() => trace.traceToScene({ resourceSpans: [] })).toThrow(/no spans/);
  });
});

describe("jsonExtract", () => {
  it("finds JSON in prose, fences and with trailing commas", () => {
    expect(jsonExtract.extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(jsonExtract.extractJson('Here:\n```json\n{"a":"}"}\n```')).toEqual({ a: "}" });
    expect(jsonExtract.extractJson('Sure! {"a":[1,2,],} done')).toEqual({ a: [1, 2] });
  });
  it("explains empty and non-JSON replies", () => {
    expect(() => jsonExtract.extractJson("  ")).toThrow(/empty/);
    expect(() => jsonExtract.extractJson("no json here")).toThrow(/no JSON/);
  });
});

describe("blocks", () => {
  const ctx = { sourceIds: new Set(["s1"]) };
  const sceneRaw = {
    title: "t",
    actors: [{ id: "a", label: "A" }, { id: "b", label: "B", kind: "weird" }],
    steps: [{ id: "1", from: "a", to: "b", label: "go", narration: "n", refs: ["s1", { sourceId: "s9" }] }],
  };
  it("assigns ids, coerces refs and repairs kinds", () => {
    const n = blocks.normalizeBlocks([{ type: "markdown", md: "x" }, { type: "scene", scene: sceneRaw }], ctx);
    expect(n.fatal).toEqual([]);
    expect(n.blocks).toHaveLength(2);
    const s = n.blocks[1]!;
    if (s.type !== "scene") throw new Error("expected scene");
    expect(s.scene.actors[1]!.kind).toBe("service");
    expect(s.scene.steps[0]!.refs).toEqual([{ type: "source", sourceId: "s1" }]);
  });
  it("drops a malformed ref instead of rejecting the diagram", () => {
    const step = { ...sceneRaw.steps[0], refs: ["s1", { type: "code", step: 4 }, { type: "session", n: 2 }, 7, { type: "code", path: "a.py", lines: "3-5" }] };
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-refs-"));
    fs.writeFileSync(path.join(repoRoot, "a.py"), "1\n2\n3\n4\n5\n6\n");
    const n = blocks.normalizeBlocks([{ type: "scene", scene: { ...sceneRaw, steps: [step] } }], { ...ctx, repoRoot });
    expect(n.fatal).toEqual([]);
    const s = n.blocks[0]!;
    if (s.type !== "scene") throw new Error("expected scene");
    expect(s.scene.steps[0]!.refs).toEqual([
      { type: "source", sourceId: "s1" },
      { type: "code", file: "a.py", startLine: 3, endLine: 5 },
    ]);
  });
  it("flags fatal problems: empty, unknown actors, bad quiz answer", () => {
    expect(blocks.normalizeBlocks([], ctx).fatal[0]).toMatch(/empty/);
    const bad = blocks.normalizeBlocks(
      [
        { type: "scene", scene: { ...sceneRaw, steps: [{ id: "1", from: "a", to: "zz", label: "go", narration: "n" }] } },
        { type: "quiz", question: "q", options: ["x", "y"], answer: 5, explanation: "e" },
      ],
      ctx,
    );
    expect(bad.blocks).toEqual([]);
    expect(bad.fatal.join(" ")).toMatch(/unknown actor "zz"/);
    expect(bad.fatal.join(" ")).toMatch(/out of range/);
  });
});

describe("chapterGoal", () => {
  it("drops the reader lead-in and capitalizes", () => {
    expect(look.chapterGoal("The reader can narrate the whole journey")).toBe("Narrate the whole journey");
    expect(look.chapterGoal("you will be able to explain why")).toBe("Explain why");
    expect(look.chapterGoal("Explain caching")).toBe("Explain caching");
    expect(look.chapterGoal("x")).toBe("X");
    expect(look.chapterGoal("  ")).toBe("");
  });
});

describe("review", () => {
  const t0 = new Date("2026-01-01T00:00:00Z");
  it("grows intervals and resets on again", () => {
    expect(review.schedule(undefined, "good", t0).interval).toBe(1);
    expect(review.schedule(1, "good", t0).interval).toBe(3);
    expect(review.schedule(3, "easy", t0).interval).toBe(12);
    expect(review.schedule(100, "easy", t0).interval).toBe(review.MAX_INTERVAL_DAYS);
    expect(review.schedule(30, "again", t0)).toEqual({ interval: 0, due: "2026-01-01T00:10:00.000Z" });
  });
  it("finds the paragraph a card's quote came from, without citations", () => {
    const md = "## Heading\n\nFirst idea [s1].\n\nThe model **scores** every next token [s2][s3]. Then it picks one.";
    expect(review.cardContext(md, "The model scores every next token")).toBe("The model **scores** every next token. Then it picks one.");
    expect(review.cardContext(md, "not in the text")).toBe("First idea.");
    expect(review.cardContext("Only one paragraph.")).toBe("Only one paragraph.");
    expect(review.cardContext("")).toBe("");
    expect(review.cardContext("x".repeat(review.CONTEXT_CHARS + 50)).endsWith("…")).toBe(true);
  });
});

describe("language detection", () => {
  it("reads the script of the reader's words", async () => {
    const prompts = await import("../src/server/pipeline/prompts");
    expect(prompts.detectLanguage("How the TLS 1.3 handshake works")).toBe("English");
    expect(prompts.detectLanguage("OAuth PKCE 是怎么工作的")).toBe("Simplified Chinese");
    expect(prompts.detectLanguage("")).toBeUndefined();
    expect(prompts.detectLanguage("x")).toBeUndefined();
    expect(prompts.resolveLanguage("auto", "How DNS works")).toBe("English");
    expect(prompts.resolveLanguage("Deutsch", "How DNS works")).toBe("Deutsch");
    expect(prompts.resolveLanguage(undefined, "")).toBe("auto");
  });
});
