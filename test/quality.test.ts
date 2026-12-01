// Regressions from the live quality matrix (qa/): reading what a request asks for, keeping a
// long session's middle, and the checks that send a plan or chapter back for repair.
import * as vitest from "vitest";
import * as scope from "../src/server/pipeline/scope";
import * as generate from "../src/server/pipeline/generate";
import * as prompts from "../src/server/pipeline/prompts";
import * as blocks from "../src/server/pipeline/blocks";
import * as sessions from "../src/server/sessions";
import * as sceneLib from "../src/shared/scene";
import type * as schema from "../src/shared/schema";

const { describe, it, expect } = vitest;

describe("reading a request's intent from its wording", () => {
  it("hears a beginner in Chinese and keeps a mechanism question as one diagram", () => {
    const zh = scope.readIntent("给完全没有基础的新手讲讲大语言模型是怎么训练出来的，要通俗易懂");
    expect(zh.level).toBe("beginner");
    const url = scope.readIntent("What happens when you type a URL into the browser and press Enter? Explain it for a beginner.");
    expect([url.level, url.book]).toEqual(["beginner", false]);
  });

  it("makes a short intro with a chapter limit a book of that many chapters", () => {
    const raft = scope.readIntent("Give me a short intro to Raft consensus, just the essentials, no more than 3 chapters");
    expect(raft).toMatchObject({ book: true, short: true, chapters: 3 });
  });

  it("hears an expert and a focus, and a focus makes a book", () => {
    const mvcc = scope.readIntent("Explain how Postgres MVCC works for an expert audience. Focus on VACUUM and transaction ID wraparound.");
    expect(mvcc).toMatchObject({ book: true, level: "expert" });
    expect(mvcc.focus).toContain("VACUUM");
  });

  it("hears a code ask and a step-by-step guide", () => {
    expect(scope.readIntent("Teach me how to build a production rate limiter in Go, with code")).toMatchObject({ book: true, code: true });
    expect(scope.readIntent("手把手教我用 Docker 和 Nginx 把一个 Node.js 应用部署到云服务器上，带 HTTPS")).toMatchObject({ book: true, stepByStep: true });
  });

  it("asks for nothing when the request is empty or one word", () => {
    expect(scope.readIntent("")).toMatchObject({ book: false, short: false, code: false, focus: "", chapters: undefined, level: undefined });
    expect(scope.readIntent("Kafka")).toMatchObject({ book: false, focus: "", chapters: undefined });
  });

  it("reads chapter counts in words, digits and Chinese numerals, and ignores ones out of range", () => {
    expect(scope.chaptersAsked("in five chapters")).toBe(5);
    expect(scope.chaptersAsked("4 chapters please")).toBe(4);
    expect(scope.chaptersAsked("分三章讲")).toBe(3);
    expect(scope.chaptersAsked("in 40 chapters")).toBeUndefined();
    expect(scope.chaptersAsked("")).toBeUndefined();
  });
});

const topicBook = (over: Partial<schema.Book> = {}): schema.Book =>
  ({ mode: "topic", depth: "quick", level: "intermediate", levelAuto: true, length: "standard", sources: [], chapters: [], ...over }) as schema.Book;

describe("applying the model's reading of a request", () => {
  it("turns a quick book into a full step-by-step guide for a beginner, and says so", () => {
    const b = topicBook();
    const said = generate.applyIntent(b, { book: true, broad: true, stepByStep: true, level: "beginner", chapters: null }, { depth: false, length: false });
    expect([b.depth, b.broad, b.guide, b.level]).toEqual(["full", true, true, "beginner"]);
    expect(said).toBe("Reading your request: a step-by-step guide, for a beginner");
  });

  it("keeps the reader's own depth, length and level choices", () => {
    const b = topicBook({ levelAuto: undefined, level: "expert" });
    generate.applyIntent(b, { book: true, broad: true, level: "beginner", short: true }, { depth: true, length: true });
    expect([b.depth, b.level, b.length, b.asks]).toEqual(["quick", "expert", "standard", { short: true }]);
  });

  it("reports nothing when the reading changes nothing", () => {
    expect(generate.applyIntent(topicBook(), {}, { depth: false, length: false })).toBe("");
  });
});

describe("checking a plan and a chapter before they are used", () => {
  const plan = (n: number, bible: unknown) => ({ chapters: Array.from({ length: n }, () => ({}) as never), bible });

  it("wants the asked chapter count and a bible of fixed facts for a topic book", () => {
    expect(generate.planProblems(plan(3, ["domain: shop.example"]), { mode: "topic", asks: { chapters: 3 } })).toEqual([]);
    const problems = generate.planProblems(plan(5, undefined), { mode: "topic", asks: { chapters: 3 } });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("asked for 3 chapter(s)");
    expect(generate.planProblems(plan(1, undefined), { mode: "repo" })).toEqual([]);
  });

  it("wants a code book's files fixed in the bible", () => {
    const code = { mode: "topic", asks: { code: true } } as const;
    expect(generate.planProblems(plan(2, "lang: Go"), code)[0]).toContain("fixes no files");
    expect(generate.planProblems(plan(2, "lang: Go\nfile limiter.go: chapter 1; type Limiter interface { Decide(key string) Decision }"), code)).toEqual([]);
    expect(generate.planProblems(plan(2, "lang: Go"), { mode: "topic", asks: { code: false } })).toEqual([]);
    const sources = [{ id: "s1", title: "RFC 6750: OAuth 2.0 ****** Usage" }];
    expect(generate.planProblems({ ...plan(1, "lang: Go"), sources }, { mode: "topic" }).join()).toContain("masked");
  });

  it("writes the bible as lines whatever shape the model gives it", () => {
    expect(generate.bibleText({ domain: "shop.example", port: 3000 })).toBe("domain: shop.example\nport: 3000");
    expect(generate.bibleText(["a", "b"])).toBe("a\nb");
    expect(generate.bibleText(undefined)).toBe("");
  });

  it("sends back a chapter with no scene, no code when code was asked, or too few sections in a broad book", () => {
    const md = (text: string) => ({ id: "m", type: "markdown", md: text }) as schema.Block;
    const scene = { id: "s", type: "scene" } as unknown as schema.Block;
    expect(generate.chapterProblems([], {})).toEqual(["the chapter needs at least one valid scene block"]);
    expect(generate.chapterProblems([scene], { asks: { code: true } })[0]).toContain("asked for code");
    expect(generate.chapterProblems([scene, md("### One\n### Two")], { broad: true })[0]).toContain("it has 2");
    expect(generate.chapterProblems([scene, md("### One\n### Two\n### Three")], { broad: true })).toEqual([]);
  });

  it("lists a plan's owned examples back from its text", () => {
    const text = "Goal: g\nExamples this chapter owns:\n- the 429 at peak\n- burst of 50\nScenes to draw:\n- x";
    expect(generate.planList(text, "Examples this chapter owns:")).toEqual(["the 429 at peak", "burst of 50"]);
    expect(generate.planList(undefined, "Examples this chapter owns:")).toEqual([]);
  });

  it("gives the chapter writer the fixed facts and the reader's asks", () => {
    const p = prompts.asksLine({ chapters: 3, short: true, code: true, focus: "leader election" });
    expect(p).toContain("leader election");
    expect(prompts.asksLine(undefined)).toBe("");
  });
});

describe("the reader's own material among sources", () => {
  it("maps a re-listed copy of the reader's material to u1 instead of adding it again", () => {
    const b = { sources: [{ id: "u1", title: "In Search of an Understandable Consensus Algorithm", kind: "user" }] } as unknown as schema.Book;
    const map = generate.mergeSources(b, [{ id: "s1", title: "In Search of an Understandable Consensus Algorithm (Extended Version)" }, { id: "s2", title: "etcd raft docs", url: "https://etcd.io/raft" }], "web");
    expect(Object.fromEntries(map)).toEqual({ s1: "u1", s2: "s2" });
    expect(b.sources.map((s) => s.id)).toEqual(["u1", "s2"]);
  });
});

describe("a long session's transcript", () => {
  it("spreads kept steps from both ends towards the middle", () => {
    expect(sessions.spreadOrder(0)).toEqual([]);
    expect(sessions.spreadOrder(1)).toEqual([0]);
    expect(sessions.spreadOrder(5)).toEqual([0, 4, 2, 1, 3]);
  });

  it("keeps steps from the middle and the agent's whole last message when it must cut", () => {
    const steps: sessions.SessionStep[] = Array.from({ length: 400 }, (_, i) => ({ n: i + 1, kind: "tool", tool: "bash", text: `step ${i + 1} ${"x".repeat(200)}` }));
    steps[0] = { n: 1, kind: "user", text: "fix the story bugs" };
    const last = `Done. ${"Fixed the ending. ".repeat(60)}END-OF-SUMMARY`;
    steps[399] = { n: 400, kind: "agent", text: last };
    const text = sessions.renderTranscript(steps, 12_000);
    expect(text.length).toBeLessThanOrEqual(12_000 + 2_000);
    expect(text).toContain("[e200]");
    expect(text).toContain("END-OF-SUMMARY");
    expect(text).toContain("step(s) left out");
  });
});

describe("cleaning model text", () => {
  it("drops link definitions outside code fences only", () => {
    expect(blocks.stripLinkDefinitions("See [docs][1].\n\n[1]: https://example.com \"Docs\"\n")).toBe("See [docs][1].");
    expect(blocks.stripLinkDefinitions("```\n[1]: https://example.com\n```")).toBe("```\n[1]: https://example.com\n```");
    expect(blocks.stripLinkDefinitions("")).toBe("");
  });

  it("clips a long payload at a field boundary, not mid-word", () => {
    const payload = `ClientHello{version:0x0303, ${Array.from({ length: 12 }, (_, i) => `field_${i}:value_${i}`).join(", ")}}`;
    const clipped = sceneLib.clipPayload(payload, 160);
    expect(clipped.length).toBeLessThanOrEqual(160);
    expect(clipped.endsWith(", …")).toBe(true);
    expect(sceneLib.clipPayload("short", 160)).toBe("short");
    expect(sceneLib.clipPayload("x".repeat(200), 160)).toHaveLength(160);
  });
});

describe("a Copilot call cut off by a network blip", () => {
  /** A fake `copilot` that says nothing on its first run and answers on later ones. */
  const fakeCopilot = async (answerOn: number) => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "howbook-fake-copilot-"));
    const bin = path.join(dir, "copilot");
    const count = path.join(dir, "count");
    const answer = JSON.stringify({ type: "assistant.message", data: { content: '{"ok":true}', phase: "final_answer" } });
    fs.writeFileSync(bin, `#!/bin/sh\nn=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${count}"\n[ "$n" -ge ${answerOn} ] && echo '${answer}'\nexit 0\n`, { mode: 0o755 });
    return { bin, runs: () => Number(fs.readFileSync(count, "utf8")) };
  };

  it("retries once and returns the answer", async () => {
    const cli = await import("../src/server/providers/cli");
    const fake = await fakeCopilot(2);
    const provider = new cli.CopilotCliProvider(fake.bin);
    provider.retryDelayMs = 0;
    expect((await provider.complete({ system: "s", prompt: "p" })).text).toBe('{"ok":true}');
    expect(fake.runs()).toBe(2);
  });

  it("gives up after one retry", async () => {
    const cli = await import("../src/server/providers/cli");
    const fake = await fakeCopilot(99);
    const provider = new cli.CopilotCliProvider(fake.bin);
    provider.retryDelayMs = 0;
    await expect(provider.complete({ system: "s", prompt: "p" })).rejects.toThrow("exit code 0");
    expect(fake.runs()).toBe(2);
  });
});

describe("telling the model what was wrong with its reply", () => {
  it("names the fields at fault, or only the shape when there are none", async () => {
    const z = await import("zod");
    const parsed = z.object({ title: z.string(), scene: z.object({ id: z.string() }) }).safeParse({ title: 3, scene: {} });
    expect(parsed.success).toBe(false);
    const said = blocks.shapeProblem('{"title","scene"}', parsed.error!);
    expect(said).toContain('reply must be {"title","scene"} (');
    expect(said).toContain("title:");
    expect(said).toContain("scene.id:");
    expect(blocks.shapeProblem("{}", new z.ZodError([]))).toBe("reply must be {}");
  });
});

describe("a focus that only restates the request", () => {
  const request = "给完全没有基础的新手讲讲大语言模型是怎么训练出来的，要通俗易懂";

  it("is dropped, while a real focus is kept", () => {
    expect(generate.restates("大语言模型是怎么训练出来的，要通俗易懂", request)).toBe(true);
    expect(generate.restates("VACUUM and transaction ID wraparound", "Explain how Postgres MVCC works for an expert audience. Focus on VACUUM and transaction ID wraparound.")).toBe(false);
    expect(generate.restates("", request)).toBe(false);
    const b = topicBook({ prompt: request });
    generate.applyIntent(b, { focus: "大语言模型是怎么训练出来的，要通俗易懂" }, { depth: false, length: false });
    expect(b.asks?.focus).toBeUndefined();
  });
});

describe("sources a chapter reads on its own", () => {
  const sources: schema.Source[] = [
    { id: "s1", title: "Certbot User Guide", url: "https://eff-certbot.readthedocs.io/en/stable/using.html", kind: "web" },
    { id: "s2", title: "Node.js Docker image", url: "https://github.com/nodejs/docker-node", kind: "web" },
  ];
  const md = (text: string): schema.Block => ({ id: "md-1", type: "markdown", md: text }) as schema.Block;

  it("flags a listed id given to another page, in either order, and nothing else", () => {
    expect(generate.mislabelledCites([md("Port 80 must be open. [s2] [Challenge Types](https://letsencrypt.org/docs/challenge-types/)")], sources)).toHaveLength(1);
    expect(generate.mislabelledCites([md("See [Challenge Types](https://letsencrypt.org/docs/challenge-types/) [s1].")], sources)[0]).toContain("[s1]");
    expect(generate.mislabelledCites([md("Run as `node`. [s2] [docker-node](https://github.com/nodejs/docker-node/)")], sources)).toEqual([]);
    expect(generate.mislabelledCites([md("Plain text [s1].")], sources)).toEqual([]);
    expect(generate.mislabelledCites([], sources)).toEqual([]);
  });

  it("numbers a page a chapter adds after the book's sources and rewrites its citations", () => {
    const b = { sources: [...sources] } as schema.Book;
    const map = generate.mergeSources(b, [{ id: "n1", title: "Challenge Types", url: "https://letsencrypt.org/docs/challenge-types/" }], "web");
    expect(map.get("n1")).toBe("s3");
    expect(generate.renameCites({ md: "Open port 80 [n1]." }, map)).toEqual({ md: "Open port 80 [s3]." });
    expect(b.sources.map((x) => x.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("shows a chapter its main sources in full and the rest of the book's by title", () => {
    const text = generate.sourcesText([{ ...sources[0]!, excerpt: "HTTP-01 needs port 80" }, { ...sources[1]!, excerpt: "USER node" }], ["s2"]);
    expect(text.indexOf("[s2]")).toBeLessThan(text.indexOf("Also in this book:"));
    expect(text).toContain("USER node");
    expect(text).toContain("[s1] Certbot User Guide");
    expect(text).not.toContain("HTTP-01 needs port 80");
    expect(generate.sourcesText([], ["s1"])).toContain("no sources");
  });
});

describe("second-round chapter fixes", () => {
  it("ranks the agent's messages that use a topic's distinctive names", () => {
    const agent = (n: number, text: string): sessions.SessionStep => ({ n, kind: "agent", text });
    const steps = [agent(1, "Reading the code"), agent(2, "Luis moved 3 times; fixed in 0a31cb4"), agent(3, "Luis replayed"), agent(4, "Reading the code")];
    expect(sessions.relevantSteps(steps, "Luis and the fix in 0a31cb4")).toEqual([1, 2]);
    expect(sessions.relevantSteps(steps, "")).toEqual([]);
    expect(sessions.relevantSteps([], "Luis")).toEqual([]);
    expect(sessions.relevantSteps([agent(1, "Luis")], "Luis")).toEqual([0]);
  });

  it("finds the agent's report on each request", () => {
    const step = (n: number, kind: "user" | "agent" | "tool"): sessions.SessionStep => ({ n, kind, tool: "bash", text: `s${n}` });
    expect(sessions.turnReports([])).toEqual([]);
    expect(sessions.turnReports([step(1, "user")])).toEqual([]);
    expect(sessions.turnReports([step(1, "user"), step(2, "agent"), step(3, "tool"), step(4, "agent"), step(5, "user"), step(6, "tool"), step(7, "agent")])).toEqual([3, 6]);
  });

  const md = (text: string): schema.Block => ({ id: "md-1", type: "markdown", md: text }) as schema.Block;

  it("rewrites custom cite ids in prose but leaves code indexes alone", () => {
    const map = new Map([["dispatch-code", "s4"], ["i", "s5"], ["1", "s6"]]);
    expect(generate.renameCites({ md: "The switch [dispatch-code] uses `a[1]` and `x[i]`." }, map)).toEqual({ md: "The switch [s4] uses `a[1]` and `x[i]`." });
    expect(generate.renameCites({ md: "" }, map)).toEqual({ md: "" });
  });

  it("drops a first heading that only repeats the chapter title", () => {
    expect(generate.dropTitleHeading([md("## Step 2: Cache the answer\n\nThe resolver keeps it.")], "Step 2: Cache the answer")).toEqual([md("The resolver keeps it.")]);
    expect(generate.dropTitleHeading([md("### 缓存答案"), md("正文")], "第2步：缓存答案")).toEqual([md("正文")]);
    expect(generate.dropTitleHeading([md("### Why TTLs exist\n\nText")], "Cache the answer")).toHaveLength(1);
    expect(generate.dropTitleHeading([], "Anything")).toEqual([]);
  });

  it("applies a consistency edit only where its text occurs exactly once in its chapter", () => {
    const chapter = (...b: schema.Block[]) => ({ id: "c", title: "t", status: "done", blocks: b }) as unknown as schema.Chapter;
    const code = () => ({ id: "f", type: "code", lang: "go", code: 'return errors.New("rate_limited")', caption: "middleware.go: the check" }) as schema.Block;
    const prose = () => md("Binding to 127.0.0.1 keeps the port private. The reason is long.\n\nNext.");
    const book = [chapter(prose()), chapter(code(), prose())];
    const r = generate.applyEdits(book, [
      { chapter: 2, find: '"rate_limited"', replace: '"quota_exceeded"', why: "chapter 1 names the code" },
      { chapter: 2, find: "Binding to 127.0.0.1 keeps the port private. The reason is long.", replace: "As in Step 1, the port stays private.", why: "repeat" },
      { chapter: 1, find: "not in the chapter", replace: "x", why: "" },
      { chapter: 3, find: "Next.", replace: "y", why: "" },
      { chapter: 1, find: "Next.", replace: "Next.", why: "" },
      { chapter: 1, find: "Next.", replace: "Authorization: ******", why: "" },
    ]);
    expect(r.applied).toBe(2);
    expect(r.skipped).toHaveLength(4);
    expect((book[1]!.blocks[0] as Extract<schema.Block, { type: "code" }>).code).toBe('return errors.New("quota_exceeded")');
    expect((book[1]!.blocks[1] as Extract<schema.Block, { type: "markdown" }>).md).toBe("As in Step 1, the port stays private.\n\nNext.");
    expect((book[0]!.blocks[0] as Extract<schema.Block, { type: "markdown" }>).md).toContain("The reason is long.");
    const twice = [chapter(md("Next. Next."))];
    expect(generate.applyEdits(twice, [{ chapter: 1, find: "Next.", replace: "Then.", why: "" }])).toEqual({ applied: 0, skipped: ["chapter 1: the text to change occurs 2 times"] });
    expect(generate.applyEdits(twice, [])).toEqual({ applied: 0, skipped: [] });
  });

  it("applies a consistency edit the pass filed under the wrong chapter, and edits labels and quiz options", () => {
    const quiz = { id: "q", type: "quiz", question: "Which code?", options: ["rate_limited", "busy"], answer: 0, explanation: "See step 1." } as schema.Block;
    const scene = { id: "s", type: "scene", scene: { id: "x", title: "Reject", layout: "sequence", actors: [], steps: [{ id: "s1", from: "a", to: "b", label: "Return rate_limited", narration: "The limiter says no." }] } } as unknown as schema.Block;
    const book = [
      { id: "a", title: "t", status: "done", blocks: [quiz] },
      { id: "b", title: "t", status: "done", blocks: [scene] },
    ] as unknown as schema.Chapter[];
    const r = generate.applyEdits(book, [
      { chapter: 1, find: "Return rate_limited", replace: "Return quota_exceeded", why: "" },
      { chapter: 2, find: "rate_limited", replace: "quota_exceeded", why: "" },
    ]);
    expect(r).toEqual({ applied: 2, skipped: [] });
    expect((scene as Extract<schema.Block, { type: "scene" }>).scene.steps[0]!.label).toBe("Return quota_exceeded");
    expect((quiz as Extract<schema.Block, { type: "quiz" }>).options).toEqual(["quota_exceeded", "busy"]);
  });

  it("gives the consistency pass the chapters as numbered text, repository code by reference only", () => {
    const repoCode = { id: "r", type: "code", lang: "ts", code: "secret()", ref: { file: "src/a.ts", startLine: 1, endLine: 9 } } as schema.Block;
    const own = { id: "o", type: "code", lang: "go", code: "func Allow() bool", caption: "limiter.go: the API" } as schema.Block;
    const book = {
      chapters: [
        { id: "lead", title: "Lead", status: "done", kind: "lead", blocks: [] },
        { id: "a", title: "Build it", status: "done", blocks: [md("Intro"), own, repoCode] },
        { id: "b", title: "Test it", status: "pending", blocks: [] },
      ],
    } as unknown as schema.Book;
    const text = generate.editorText(book);
    expect(text).toContain("=== CHAPTER 1: Build it ===");
    expect(text).toContain("```go caption: limiter.go: the API\nfunc Allow() bool\n```");
    expect(text).toContain("(code from src/a.ts:1-9)");
    expect(text).not.toContain("secret()");
    expect(text).toContain("=== CHAPTER 2: Test it ===\n(not written)");
    expect(generate.editorText(book, 10)).toContain("(the rest of the book is cut off here)");
    expect(generate.editorText({ chapters: [] } as unknown as schema.Book)).toBe("");
  });

  it("gives guides and code books the files so far", () => {
    expect(generate.buildsFiles({ guide: true })).toBe(true);
    expect(generate.buildsFiles({ asks: { code: true } })).toBe(true);
    expect(generate.buildsFiles({ asks: { short: true } })).toBe(false);
    expect(generate.buildsFiles(undefined)).toBe(false);
  });

  it("tracks the files a guide built and catches a 'final' copy that drifted", () => {
    const code = (caption: string, text: string) => ({ id: "c", type: "code", lang: "", code: text, caption }) as schema.Block;
    expect(generate.filePath(code("保存为 /opt/app/server.js；完整应用。", "x"))).toBe("/opt/app/server.js");
    expect(generate.filePath(code("app/Dockerfile", "x"))).toBe("app/Dockerfile");
    expect(generate.filePath(code("在服务器运行；输出应包含 Client。", "x"))).toBeUndefined();
    const chapter = (status: string, ...b: schema.Block[]) => ({ id: "c", title: "t", status, blocks: b }) as unknown as schema.Chapter;
    const files = generate.builtFiles([chapter("done", code("compose.yaml: first", "a: 1")), chapter("done", code("compose.yaml: adds nginx", "a: 2")), chapter("writing", code("x.conf: draft", "z"))]);
    expect([...files.keys()]).toEqual(["compose.yaml"]);
    expect(files.get("compose.yaml")).toMatchObject({ code: "a: 2", chapter: 1 });
    expect(generate.builtFilesText(files)).toContain("compose.yaml (as of step 2)");
    expect(generate.builtFilesText(new Map())).toBe("");
    expect(generate.fileDrift([code("compose.yaml：最终版本", "a: 3")], files).join()).toContain("compose.yaml");
    expect(generate.fileDrift([code("compose.yaml: adds TLS", "a: 3"), code("compose.yaml: final", "a: 3")], files)).toEqual([]);
    expect(generate.fileDrift([code("compose.yaml: final", "a: 2  ")], files)).toEqual([]);
    expect(generate.fileDrift([], files)).toEqual([]);
    const finalSection = { id: "m", type: "markdown", md: "### 最终文件" } as schema.Block;
    expect(generate.fileDrift([finalSection, code("compose.yaml", "a: 9")], files)).toHaveLength(1);
    const changeStep = { id: "m", type: "markdown", md: "### 4. 修改日志配置，汇集最终文件" } as schema.Block;
    expect(generate.fileDrift([changeStep, code("compose.yaml：完整新版本，仅新增 logging 块", "a: 9")], files)).toEqual([]);
    expect(generate.filePath(code("/opt/app/：最终目录", "/opt/app/\n├── compose.yaml"))).toBeUndefined();
    const written = code("compose.yaml: create it", "sudo tee compose.yaml > /dev/null <<'EOF'\na: 7\nEOF\nsudo chmod 0644 compose.yaml");
    expect(generate.fileDrift([written, finalSection, code("compose.yaml", "a: 7")], files)).toEqual([]);
  });

  it("sends back a chapter that keeps talking about its own sourcing, but allows a couple", () => {
    const scene = { id: "sc", type: "scene", scene: { id: "x", title: "t", layout: "sequence", actors: [], steps: [] } } as unknown as schema.Block;
    const hedgy = md("These values are illustrative. The call graph is inferred. 依据代码推断 the order. Output is not measured.");
    expect(generate.chapterProblems([scene, hedgy], {}).join()).toContain("sourcing");
    expect(generate.chapterProblems([scene, md("The values are illustrative. Type inference picks the type.")], {})).toEqual([]);
    expect(generate.chapterProblems([scene], {})).toEqual([]);
  });

  it("sends back a chapter that talks about the writer's tools or packs code onto one line", () => {
    const scene = { id: "sc", type: "scene", scene: { id: "x", title: "t", layout: "sequence", actors: [], steps: [] } } as unknown as schema.Block;
    const go = (code: string) => ({ id: "g", type: "code", lang: "go", code }) as schema.Block;
    const leak = md("The available tools here can read files but cannot execute Go. These commands were not run.");
    expect(generate.chapterProblems([scene, leak], {}).join()).toContain("your own tools");
    expect(generate.chapterProblems([scene, md("以上命令未实际运行。")], {}).join()).toContain("your own tools");
    expect(generate.chapterProblems([scene, md("The hook was not run because the tools in the image are old.")], {})).toEqual([]);
    expect(generate.packedCode(go("apiMux:=http.NewServeMux(); a:=1; b:=2; c:=3"))).toBe(true);
    expect(generate.packedCode(go('for i := 0; i < n; i++ {\n\tfmt.Println("a; b; c; d")\n}'))).toBe(false);
    expect(generate.packedCode({ id: "s", type: "code", lang: "bash", code: "set -e; cd app; go test ./...; go vet ./..." } as schema.Block)).toBe(false);
    expect(generate.chapterProblems([scene, go("x := 1; y := 2; z := 3; w := 4")], {}).join()).toContain("one statement per line");
  });

  it("flags text a provider masked as a secret", () => {
    const scene = { id: "sc", type: "scene", scene: { id: "x", title: "t", layout: "sequence", actors: [], steps: [] } } as unknown as schema.Block;
    expect(generate.chapterProblems([scene, md("Send the header ****** to the gateway.")], {}).join()).toContain("masked");
    expect(generate.chapterProblems([scene, md("A **bold** word.")], {})).toEqual([]);
    const curl = { id: "k", type: "code", lang: "bash", code: 'curl -H "Authorization: ******" http://x' } as schema.Block;
    expect(generate.chapterProblems([scene, curl], {}).join()).toContain("--oauth2-bearer");
    const step = { id: "1", from: "a", to: "b", label: "Request", payload: "GET /x; Authorization: ******", narration: "n" };
    const payload = { ...scene, scene: { ...(scene as { scene: object }).scene, steps: [step] } } as unknown as schema.Block;
    expect(generate.chapterProblems([payload], {}).join()).toContain("masked");
    expect(generate.maskedProblem("")).toBeUndefined();
  });

  it("shows chapters the opening diagram's steps, and nothing when there is none", () => {
    const lead = {
      id: "c0", kind: "lead", title: "Lead", status: "done",
      blocks: [{ id: "b", type: "scene", scene: { id: "x", title: "A lookup", layout: "sequence", actors: [], steps: [{ id: "s1", from: "a", to: "b", label: "Ask the resolver", narration: "The stub sends a query." }] } }],
    } as unknown as schema.Chapter;
    expect(generate.leadText({ chapters: [lead] } as unknown as schema.Book)).toContain("1. Ask the resolver: The stub sends a query.");
    expect(generate.leadText({ chapters: [] } as unknown as schema.Book)).toBe("");
  });

  it("keeps a focused step and the agent's report after it when the transcript is cut", () => {
    const steps: sessions.SessionStep[] = Array.from({ length: 400 }, (_, i) => ({ n: i + 1, kind: "tool", tool: "bash", text: `step ${i + 1} ${"x".repeat(200)}` }));
    steps[0] = { n: 1, kind: "user", text: "fix the story bugs" };
    steps[250] = { n: 251, kind: "user", text: "Luis says the move offer is ignored" };
    steps[256] = { n: 257, kind: "agent", text: `Found it: the refusal was never stored. ${"Checked the save path. ".repeat(20)}FOCUS-RESULT` };
    steps[399] = { n: 400, kind: "agent", text: "All done." };
    expect(sessions.renderTranscript(steps, 12_000)).not.toContain("FOCUS-RESULT");
    expect(sessions.renderTranscript(steps, 12_000, [251])).toContain("FOCUS-RESULT");
    expect(sessions.focusWindows(steps, [])).toEqual(new Set());
    steps[379] = { n: 380, kind: "agent", text: "Luis now: 1 move offer, refusal remembered. TURN-REPORT" };
    steps[380] = { n: 381, kind: "user", text: "next thing" };
    expect(sessions.renderTranscript(steps, 12_000, [251])).toContain("TURN-REPORT");
    expect(sessions.focusWindows(steps, [9999])).toEqual(new Set());
  });
});
