import * as child from "node:child_process";
import * as http from "node:http";
import type * as net from "node:net";
import * as path from "node:path";
import * as util from "node:util";
import * as vitest from "vitest";

const { describe, it, expect } = vitest;
const run = util.promisify(child.execFile);
const ROOT = path.join(import.meta.dirname, "..");
/** Starting the CLI under tsx takes a second or two; leave room on a slow CI runner. */
const CLI_TIMEOUT_MS = 20_000;

/** A stand-in HowBook server that records each book request the CLI makes. */
async function fakeServer(): Promise<{ port: number; bodies: unknown[]; close: () => void }> {
  const bodies: unknown[] = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url === "/api/books" && req.method === "POST") bodies.push(JSON.parse(raw));
      res.setHeader("content-type", "application/json");
      res.end(req.url === "/api/books" ? JSON.stringify({ book: { id: "book-1" } }) : "{}");
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return { port: (srv.address() as net.AddressInfo).port, bodies, close: () => srv.close() };
}

describe("cli", () => {
  it("sends `howbook repo <github url>` as the URL, not as a local folder", async () => {
    const srv = await fakeServer();
    try {
      await run(process.execPath, ["--import", "tsx", "src/cli.ts", "repo", "https://github.com/karpathy/micrograd", "--port", String(srv.port), "--no-open"], { cwd: ROOT, timeout: CLI_TIMEOUT_MS });
      expect(srv.bodies).toEqual([expect.objectContaining({ mode: "repo", repoRoot: "https://github.com/karpathy/micrograd" })]);
    } finally {
      srv.close();
    }
  }, CLI_TIMEOUT_MS + 5_000);
});
