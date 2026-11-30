import * as vitest from "vitest";
import * as scope from "../src/server/pipeline/scope";
import * as prompts from "../src/server/pipeline/prompts";

const { describe, it, expect } = vitest;

describe("scope.judge", () => {
  it("takes the owner's design-and-walk-me-through request as a broad step-by-step guide", () => {
    const j = scope.judge("how to design an enterprise level agent system, please do some research and walk me through it step by step");
    expect(j).toEqual({ scope: "broad", stepByStep: true, cue: "step by step" });
  });

  it("takes design, teach-me and research requests as broad", () => {
    for (const q of [
      "How do I build a production RAG pipeline?",
      "teach me Kubernetes networking",
      "Designing a payments platform for a marketplace",
      "a deep dive into Postgres MVCC",
      "do some research on vector databases and compare them",
      "如何设计一个企业级的 agent 系统",
      "教我从零搭建一个推荐系统",
    ]) expect([q, scope.judge(q).scope]).toEqual([q, "broad"]);
    expect(scope.judge("一步一步带我实现一个 KV 存储").stepByStep).toBe(true);
  });

  it("keeps how-does-X-work questions narrow, even with a research cue", () => {
    for (const q of ["How does TLS work?", "what happens when you type a URL", "why does my cache miss", "HTTPS 是怎么工作的", "how does DNS work? do some research"])
      expect([q, scope.judge(q).scope]).toEqual([q, "narrow"]);
  });

  it("treats empty and single-word requests as narrow", () => {
    expect(scope.judge("")).toEqual({ scope: "narrow", stepByStep: false, cue: "" });
    expect(scope.judge("   ").scope).toBe("narrow");
    expect(scope.judge("OAuth").scope).toBe("narrow");
  });
});

describe("broad book prompts", () => {
  const base = { request: "design an agent platform", level: "intermediate" as const, knows: "", language: "English", length: "standard" as const, web: true };

  it("plans more, deeper chapters for a broad request and numbered steps for a guide", () => {
    const narrow = prompts.topicResearchPrompt(base);
    expect(narrow).toContain("5 to 6 chapters");
    expect(narrow).not.toContain("BROAD REQUEST");
    const guide = prompts.topicResearchPrompt({ ...base, broad: true, guide: true });
    expect(guide).toContain("7 to 8 chapters");
    expect(guide).toContain('"Step N: <what you do>"');
    expect(prompts.topicResearchPrompt({ ...base, broad: true })).not.toContain("STEP-BY-STEP");
  });

  it("asks a broad chapter for sections, trade-offs, failure modes and, in a guide, what is in place after the step", () => {
    const args = { bookTitle: "B", plan: "1. A", chapterIndex: 2, chapterCount: 7, chapter: "Title: A", sources: "", level: "intermediate" as const, knows: "", language: "English", repo: false };
    expect(prompts.chapterPrompt(args)).toContain("900 to 1800 words");
    const broad = prompts.chapterPrompt({ ...args, broad: true, guide: true });
    expect(broad).toContain("4 to 6 sections");
    expect(broad).toContain("Failure modes");
    expect(broad).toContain("step 3 of a guide");
    expect(broad).toContain("### What you have now");
  });

  it("keeps a book on the reader's material and shows chapters the opening diagram", () => {
    const args = { bookTitle: "B", plan: "1. A", chapterIndex: 0, chapterCount: 6, chapter: "Title: A", sources: "", level: "intermediate" as const, knows: "", language: "English", repo: false, broad: true };
    expect(prompts.chapterPrompt(args)).not.toContain("reader's material");
    expect(prompts.chapterPrompt({ ...args, material: true })).toContain("teaches the reader's material");
    expect(prompts.chapterPrompt(args)).not.toContain("THE OPENING DIAGRAM");
    expect(prompts.chapterPrompt({ ...args, lead: "1. Ask the resolver" })).toContain("THE OPENING DIAGRAM the reader has already watched");
  });
});

describe("merging sources from calls that number them independently", () => {
  const book = () => ({ mode: "topic", sources: [{ id: "s1", title: "Overview A", url: "https://a.example/x", kind: "web" }, { id: "s2", title: "Overview B", url: "https://b.example/y/", kind: "web" }] }) as any;

  it("keeps a known page's id, renumbers a new page whose id is taken, and rewrites the citations", async () => {
    const generate = await import("../src/server/pipeline/generate");
    const b = book();
    const map = generate.mergeSources(b, [{ id: "s1", title: "Plan C", url: "https://c.example" }, { id: "s2", title: "Same as B", url: "http://www.b.example/y" }, { id: "s3", title: "Plan D", url: "https://d.example" }], "web");
    expect(Object.fromEntries(map)).toEqual({ s1: "s4", s2: "s2", s3: "s3" });
    expect(b.sources.map((s: any) => `${s.id}:${s.title}`)).toEqual(["s1:Overview A", "s2:Overview B", "s3:Plan D", "s4:Plan C"]);
    const cited = generate.renameCites({ md: "Hashes [s1][s3], see [s2].", refs: [{ type: "source", sourceId: "s1" }] }, map);
    expect(cited).toEqual({ md: "Hashes [s4][s3], see [s2].", refs: [{ type: "source", sourceId: "s4" }] });
  });

  it("adds nothing for an empty list and one page for a single new source", async () => {
    const generate = await import("../src/server/pipeline/generate");
    const b = book();
    expect(generate.mergeSources(b, [], "web").size).toBe(0);
    expect(b.sources.length).toBe(2);
    expect(Object.fromEntries(generate.mergeSources(b, [{ id: "s1", title: "New" }], "web"))).toEqual({ s1: "s3" });
  });

  it("renumbers the research plan's chapter sources when the overview took its ids first", async () => {
    const generate = await import("../src/server/pipeline/generate");
    const b = { ...book(), chapters: [], glossary: [], progress: [], costUsd: 0, title: "t", subtitle: "", titleByReader: false } as any;
    generate.applyPlan(b, { title: "T", subtitle: "", glossary: [], sources: [{ id: "s1", title: "Plan C", url: "https://c.example" }], chapters: [{ title: "One", goal: "g", points: [], examples: [], scenes: [], sourceIds: ["s1"], files: [] }] } as any, 0);
    expect(b.chapters[0].plan).toContain("Main sources: s3");
  });
});
