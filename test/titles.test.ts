import * as vitest from "vitest";
import * as titles from "../src/server/pipeline/titles";
import * as pageTitles from "../src/server/pageTitles";
import * as progress from "../web/src/lib/progress";
import * as cli from "../src/server/providers/cli";

const { describe, it, expect } = vitest;

describe("draftTitle", () => {
  it("makes a short title from the first clause of a long request", () => {
    const owner = "how to design an enterprise level agent system, please do some research and walk me through the architecture";
    expect(titles.draftTitle(owner)).toBe("How to design an enterprise level agent system");
  });

  it("returns an empty string for an empty or blank request", () => {
    expect(titles.draftTitle("")).toBe("");
    expect(titles.draftTitle("   \n ")).toBe("");
  });

  it("keeps a single word, capitalized", () => {
    expect(titles.draftTitle("kubernetes")).toBe("Kubernetes");
  });

  it("does not split at the dot in a name like Node.js", () => {
    expect(titles.draftTitle("how the Node.js event loop works")).toBe("How the Node.js event loop works");
  });

  it("drops polite openers", () => {
    expect(titles.draftTitle("Can you please explain how TLS works?")).toBe("How TLS works");
    expect(titles.draftTitle("explain to me git rebase")).toBe("Git rebase");
  });

  it("caps a long clause at a word boundary with an ellipsis", () => {
    const t = titles.draftTitle("one two three four five six seven eight nine ten eleven twelve");
    expect(t).toBe("One two three four five six seven eight nine…");
  });

  it("caps Chinese text by characters", () => {
    expect(titles.draftTitle("如何设计一个企业级的智能体系统并且支持多租户和权限管理以及审计日志")).toMatch(/^.{20}…$/u);
    expect(titles.draftTitle("HTTPS 握手是怎么完成的？请详细讲")).toBe("HTTPS 握手是怎么完成的");
  });
});

describe("cleanTitle", () => {
  it("strips quotes and a trailing period", () => {
    expect(titles.cleanTitle('"Designing agent systems."')).toBe("Designing agent systems");
  });

  it("rejects empty, non-string and over-long replies", () => {
    expect(titles.cleanTitle("")).toBeUndefined();
    expect(titles.cleanTitle(42)).toBeUndefined();
    expect(titles.cleanTitle("This is far too many words to be the title of any reasonable learning book")).toBeUndefined();
    expect(titles.cleanTitle("x".repeat(titles.MAX_TITLE_CHARS + 1))).toBeUndefined();
  });

  it("keeps a single word and a Chinese title", () => {
    expect(titles.cleanTitle("Kubernetes")).toBe("Kubernetes");
    expect(titles.cleanTitle("设计企业级智能体系统")).toBe("设计企业级智能体系统");
  });
});

describe("page titles", () => {
  it("finds the URL in a reading line, with or without a chapter prefix", () => {
    expect(pageTitles.readingUrl("Reading https://docs.temporal.io/activities")).toBe("https://docs.temporal.io/activities");
    expect(pageTitles.readingUrl("Ch 2 · Reading https://stripe.com/docs/x")).toBe("https://stripe.com/docs/x");
    expect(pageTitles.readingUrl("Reading src/server.ts")).toBeUndefined();
    expect(pageTitles.readingUrl("")).toBeUndefined();
  });

  it("only fetches public http(s) hosts", () => {
    expect(pageTitles.fetchable("https://docs.temporal.io/x")).toBe(true);
    for (const bad of ["file:///etc/passwd", "http://localhost:4477/api", "http://127.0.0.1/", "http://[::1]/", "http://router/", "http://nas.local/", "https://wiki.corp/x", "not a url"]) {
      expect(pageTitles.fetchable(bad), bad).toBe(false);
    }
  });

  it("reads the title, decodes entities and drops the site suffix", () => {
    expect(pageTitles.titleFromHtml("<html><head><title>What is a Temporal Activity? | Temporal Platform Documentation</title>")).toBe("What is a Temporal Activity?");
    expect(pageTitles.titleFromHtml("<title>Building effective AI agents \\ Anthropic</title>")).toBe("Building effective AI agents");
    expect(pageTitles.titleFromHtml("<title>Q&amp;A &#39;now&#39;</title>")).toBe("Q&A 'now'");
    expect(pageTitles.titleFromHtml("<html><body>no title</body></html>")).toBeUndefined();
    expect(pageTitles.titleFromHtml("")).toBeUndefined();
  });
});

describe("progress digest", () => {
  it("is empty before anything happened", () => {
    expect(progress.digest([])).toEqual({ status: "", sources: [] });
  });

  it("says a single search in plain words", () => {
    expect(progress.digest([{ text: "Searching: agent orchestration" }])).toEqual({ status: "Searching the web for “agent orchestration”", sources: [] });
  });

  it("lists each source once, picks up its page title and names the site in the status", () => {
    const d = progress.digest([
      { text: "Searching: idempotency" },
      { text: "Reading https://docs.stripe.com/api/idempotent_requests" },
      { text: "Reading src/store.js" },
      { text: "Ch 2 · Reading https://docs.stripe.com/api/idempotent_requests", title: "Idempotent requests" },
    ]);
    expect(d.status).toBe("Chapter 2 · Reading docs.stripe.com");
    expect(d.sources).toEqual([
      { key: "https://docs.stripe.com/api/idempotent_requests", kind: "web", url: "https://docs.stripe.com/api/idempotent_requests", host: "docs.stripe.com", title: "Idempotent requests" },
      { key: "src/store.js", kind: "file", title: "src/store.js" },
    ]);
  });

  it("names a page from its address until the title is known", () => {
    expect(progress.nameFromUrl("https://openai.com/guides/agent-builder-safety")).toBe("Agent builder safety");
    expect(progress.nameFromUrl("https://www.temporal.io/")).toBe("temporal.io");
    expect(progress.nameFromUrl("nonsense")).toBe("nonsense");
  });
});

describe("codex search activity", () => {
  const ev = (type: string, item: Record<string, unknown>) => cli.codexActivity({ type, item: { type: "web_search", ...item } });

  it("says it is searching before Codex knows the query, then names the query", () => {
    expect(ev("item.started", { query: "", action: { type: "other" } })).toBe("Searching the web");
    expect(ev("item.completed", { query: "temporal durable execution", action: { type: "search", query: "temporal durable execution" } })).toBe("Searching: temporal durable execution");
  });

  it("reports a page Codex opened as a reading line, and nothing for an empty completion", () => {
    expect(ev("item.completed", { query: "", action: { type: "open_page", url: "https://docs.temporal.io/workflows" } })).toBe("Reading https://docs.temporal.io/workflows");
    expect(ev("item.completed", { query: "", action: { type: "other" } })).toBeUndefined();
  });
});

describe("codex failure reason", () => {
  it("reads the reason from an error or failed-turn event, and nothing from others", () => {
    const limit = "You’ve hit your usage limit. Try again at 11:14 AM.";
    expect(cli.codexError({ type: "error", message: limit })).toBe(limit);
    expect(cli.codexError({ type: "turn.failed", error: { message: limit } })).toBe(limit);
    expect(cli.codexError({ type: "turn.completed" })).toBeUndefined();
    expect(cli.codexError({ type: "error", message: "  " })).toBeUndefined();
  });

  it("puts that reason in the one-line failure instead of the exit code", () => {
    const real = "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 11:14 AM.";
    expect(cli.failureDetail("Codex", { stdout: "", stderr: "", code: 1 }, real)).toBe(`Codex stopped without an answer: ${real}`);
  });
});
