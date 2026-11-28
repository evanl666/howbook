/**
 * Export: a book or a flow as one self-contained HTML file that plays offline,
 * built from the single-file viewer with the data inlined.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as url from "node:url";
import * as schema from "../shared/schema";

const DATA_MARKER = "<!--HOWBOOK_DATA-->";

/** The built viewer (dist/viewer/viewer.html), found next to the server bundle or in the source tree. */
export function viewerPath(): string | undefined {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "viewer", "viewer.html"),
    path.join(here, "..", "viewer", "viewer.html"),
    path.join(here, "..", "..", "dist", "viewer", "viewer.html"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

/** JSON that is safe inside a <script> element. */
export function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * Builds the export HTML.
 *
 * @param data - A book (notes and threads included) or a flow.
 * @throws Error when the viewer has not been built (`npm run build`).
 */
export function exportHtml(data: { kind: "book"; book: schema.Book } | { kind: "flow"; flow: schema.Flow }): string {
  const file = viewerPath();
  if (!file) throw new Error("The viewer is not built. Run `npm run build` first.");
  const html = fs.readFileSync(file, "utf8");
  const title = data.kind === "book" ? data.book.title : data.flow.title;
  const script = `<script id="howbook-data" type="application/json">${scriptSafeJson(data)}</script>`;
  const withTitle = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)} · HowBook</title>`);
  if (!withTitle.includes(DATA_MARKER)) throw new Error("The viewer build has no data marker.");
  return withTitle.replace(DATA_MARKER, script);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** A file name for the export, from the title. */
export function fileName(title: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "howbook";
  return `${base}.html`;
}
