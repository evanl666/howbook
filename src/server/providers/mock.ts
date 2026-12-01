/**
 * A provider that answers from canned JSON, for tests and for working on the UI
 * offline. Enable with HOWBOOK_PROVIDER=mock.
 */
import * as types from "./types";

/** The scene every mock reply uses: a login request with a wrong-password branch. */
export const MOCK_SCENE = {
  id: "login",
  title: "A login request, end to end",
  caption: "Watch where the session is created.",
  layout: "sequence",
  actors: [
    { id: "user", label: "You", kind: "user" },
    { id: "browser", label: "Browser", kind: "browser" },
    { id: "api", label: "API server", kind: "server" },
    { id: "db", label: "Postgres", kind: "database" },
  ],
  steps: [
    { id: "s1", from: "user", to: "browser", label: "Click “Sign in”", narration: "You submit the form; the browser takes over.", kind: "event" },
    { id: "s2", from: "browser", to: "api", label: "POST /login", payload: '{"email":"ada@example.com","password":"••••"}', narration: "The browser sends your credentials over HTTPS [s1].", kind: "request", refs: [{ type: "source", sourceId: "s1" }] },
    { id: "s3", from: "api", to: "db", label: "SELECT user", payload: "SELECT id, pw_hash FROM users WHERE email=$1", narration: "The server looks up the stored password hash, never the password itself.", kind: "request" },
    { id: "s4", from: "db", to: "api", label: "row", payload: "{id: 42, pw_hash: '$argon2id$…'}", narration: "One row comes back.", kind: "response" },
    { id: "s5", from: "api", to: "api", label: "verify hash", narration: "argon2 hashes the submitted password with the stored salt and compares.", kind: "internal" },
    { id: "s6", from: "api", to: "db", label: "INSERT session", narration: "A session row ties a random id to user 42.", kind: "request", state: [{ actor: "db", text: "sessions: +1 row (9f2c…)" }] },
    { id: "s7", from: "api", to: "browser", label: "200 + Set-Cookie", payload: "Set-Cookie: sid=9f2c…; HttpOnly; Secure", narration: "The cookie is HttpOnly, so page scripts cannot read it.", kind: "response", state: [{ actor: "browser", text: "cookie sid=9f2c…" }] },
  ],
  branches: [
    {
      id: "wrong-password",
      label: "Wrong password",
      forkAfter: "s5",
      steps: [{ id: "b1", from: "api", to: "browser", label: "401 Unauthorized", narration: "Same error for unknown email and wrong password, so attackers learn nothing.", kind: "error" }],
    },
  ],
};

function reply(prompt: string): unknown {
  if (prompt.includes("Your job now is RESEARCH and PLANNING")) {
    return {
      title: "How login works",
      subtitle: "From the click to the cookie",
      bible: ["user: ada@example.com (id 42)", "session cookie: sid=9f2c…"],
      sources: [{ id: "s1", title: "OWASP Authentication Cheat Sheet", url: "https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html", publisher: "OWASP", excerpt: "Use generic error messages; hash passwords with a slow algorithm." }],
      glossary: [{ term: "Session", definition: "Server-side memory of who you are, found by an id in a cookie." }],
      chapters: [
        { title: "The big picture", goal: "See a login end to end", points: ["hashing", "sessions"], scenes: ["login request"], sourceIds: ["s1"] },
        { title: "Sessions and cookies", goal: "Why the cookie is HttpOnly", points: ["cookies"], scenes: ["cookie on later requests"], sourceIds: ["s1"] },
      ],
    };
  }
  if (prompt.includes("You are writing chapter")) {
    return {
      summary: "A login request from click to cookie.",
      blocks: [
        { type: "markdown", md: "### What happens when you sign in\nYour password never gets stored. **The server stores a hash** [s1]." },
        { type: "scene", scene: MOCK_SCENE },
        { type: "callout", tone: "insight", title: "The one idea", md: "A session id is a claim ticket: useless without the server's table." },
        { type: "quiz", question: "Why return the same error for a wrong email and a wrong password?", options: ["Speed", "So attackers cannot tell which emails exist", "Smaller responses"], answer: 1, explanation: "Different errors leak which accounts exist." },
      ],
    };
  }
  if (prompt.includes("asks a follow-up question")) {
    return {
      blocks: [{ type: "markdown", md: "Think of the hash as a **fingerprint**: easy to take, impossible to turn back into the finger." }],
      followUps: ["What is a salt?", "Why argon2 and not SHA-256?"],
    };
  }
  if (prompt.includes("Name the learning book")) return { title: "How login works" };
  // Only a title: the wording-based reading of the request stays, so tests stay predictable.
  if (prompt.includes("Read what they ask for")) return { title: "How login works" };
  if (prompt.includes("saved a passage as a flashcard")) {
    return { front: "Why is argon2 slow on purpose?", back: "So each guess costs an attacker real time." };
  }
  if (prompt.includes("Rewrite the teaching text WITHOUT changing the structure")) {
    const ids = [...prompt.matchAll(/"id":"([^"]+)","from"/g)].map((m) => m[1]);
    return { title: "Narrated", intro: "What to watch.", actors: [], steps: ids.map((id) => ({ id, narration: `Narrated ${id}.` })) };
  }
  if (prompt.includes("wants one part of chapter")) {
    if (prompt.includes("WHAT TO DO: Draw this part as a scene")) return { blocks: [{ type: "scene", scene: MOCK_SCENE }], summary: "Added a diagram." };
    return { blocks: [{ type: "markdown", md: "The server checks a **fingerprint** of your password, never the password." }], summary: "Said it more simply." };
  }
  if (prompt.includes("revised.\n")) {
    const kept = [...prompt.matchAll(/^\[([\w-]+)\] \w+ \(KEPT\):/gm)].map((m) => ({ keep: m[1] }));
    return { blocks: [...kept, { type: "markdown", md: "A new closing paragraph about sessions." }], summary: "Rewrote the chapter around sessions." };
  }
  if (prompt.includes("Change it as the reader asks")) {
    return { title: "Edited", scene: { ...MOCK_SCENE, title: "Edited scene" } };
  }
  return { title: "How login works", intro: "Watch the cookie [s1].", sources: [{ id: "s1", title: "OWASP", url: "https://owasp.org" }], scene: MOCK_SCENE };
}

/** Answers every call instantly with canned JSON; costs nothing. */
export class MockProvider implements types.Provider {
  id = "mock" as const;
  label = "Mock (offline)";
  webSearch = true;
  /** Calls seen, for tests. */
  calls: types.CompleteOptions[] = [];

  async available(): Promise<types.Availability> {
    return { ok: true };
  }

  async complete(options: types.CompleteOptions): Promise<types.CompleteResult> {
    this.calls.push(options);
    if (options.tools?.web) options.onActivity?.("Searching: mock query");
    return { text: JSON.stringify(reply(options.prompt)), costUsd: 0 };
  }
}
