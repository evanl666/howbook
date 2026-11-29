/** The block hash the server uses, so the page can tell what changed since it was read. */
import type * as schema from "../../../src/shared/schema";

async function sha1Short(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

/** Same hash as the server's `blocks.blockHash`: the block without its id. */
export async function blockHash(block: schema.Block): Promise<string> {
  const { id: _id, ...rest } = block;
  return sha1Short(JSON.stringify(rest));
}
