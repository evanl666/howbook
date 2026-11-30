/**
 * Publishes finished books to the hosted gallery (docs/gallery), which the
 * Pages workflow deploys next to the viewer.
 *
 *   HOWBOOK_HOME=~/.howbook npm run gallery -- book-abc:micrograd book-def:db-index-zh …
 *   npm run pages      # then preview _site (served under /howbook/ like Pages)
 *
 * Each argument is a book id and the file name to give it (letters, digits,
 * "-" and "_": the viewer only opens such names). The cards keep the order
 * given; index.json is rewritten from these arguments alone.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as schema from "../src/shared/schema";
import * as gallery from "../src/server/gallery";
import * as store from "../src/server/store";

const OUT = path.join(import.meta.dirname, "..", "docs", "gallery");
const NAME = /^[\w-]+$/;

const items: gallery.GalleryItem[] = [];
fs.mkdirSync(OUT, { recursive: true });
for (const arg of process.argv.slice(2)) {
  const [id, name] = arg.split(":");
  if (!id || !name || !NAME.test(name)) throw new Error(`Give each book as <id>:<file-name>, not "${arg}".`);
  const book = schema.Book.parse(JSON.parse(fs.readFileSync(path.join(store.home(), "books", `${id}.json`), "utf8")));
  const { item, data } = gallery.entry(book, `${name}.json`);
  fs.writeFileSync(path.join(OUT, item.file), `${JSON.stringify(data)}\n`);
  items.push(item);
  console.log(`${item.file.padEnd(28)} ${item.chapters} ch · ${item.diagrams} diagrams · ${item.title}`);
}
if (!items.length) throw new Error("Give at least one <book-id>:<file-name>.");
fs.writeFileSync(path.join(OUT, "index.json"), `${JSON.stringify({ books: items }, null, 2)}\n`);
