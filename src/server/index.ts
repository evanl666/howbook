/** Starts the HowBook server. */
import * as honoNode from "@hono/node-server";
import * as app from "./app";
import * as store from "./store";

/** Rarely taken by other dev tools; override with --port or HOWBOOK_PORT. */
export const DEFAULT_PORT = 4477;
/** Loopback only: HowBook reads local repositories and must not be reachable from the network. */
export const HOST = "127.0.0.1";

/**
 * Listens on localhost.
 *
 * @returns The URL it serves and a function that stops it.
 * @throws Error (EADDRINUSE) when the port is taken.
 */
export function start(port = Number(process.env.HOWBOOK_PORT) || DEFAULT_PORT): Promise<{ url: string; close: () => void }> {
  const interrupted = store.failInterrupted();
  if (interrupted) console.error(`Marked ${interrupted} unfinished item(s) from an earlier run as interrupted.`);
  return new Promise((resolve, reject) => {
    const server = honoNode.serve({ fetch: app.createApp().fetch, port, hostname: HOST }, (info) => {
      resolve({ url: `http://localhost:${info.port}`, close: () => server.close() });
    });
    server.on("error", reject);
  });
}
