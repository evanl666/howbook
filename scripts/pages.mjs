/**
 * Assembles the GitHub Pages site in _site: the viewer as index.html (with
 * link-preview tags, so a shared gallery link unfurls with a picture), the
 * gallery books next to it, and .nojekyll. Run after the viewer build.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const SITE = path.join(ROOT, "_site");
const SITE_URL = "https://evanl666.github.io/howbook/";
const TITLE = "HowBook: see how your coding agent built it";
const DESCRIPTION = "Books made with HowBook: what a coding agent actually did, how well-known repos work, and big questions answered step by step, with diagrams that play.";

const meta = [
  `<meta name="description" content="${DESCRIPTION}" />`,
  `<meta property="og:type" content="website" />`,
  `<meta property="og:url" content="${SITE_URL}" />`,
  `<meta property="og:title" content="${TITLE}" />`,
  `<meta property="og:description" content="${DESCRIPTION}" />`,
  `<meta property="og:image" content="${SITE_URL}gallery/og.png" />`,
  `<meta name="twitter:card" content="summary_large_image" />`,
].join("\n    ");

fs.rmSync(SITE, { recursive: true, force: true });
fs.mkdirSync(SITE);
const viewer = fs.readFileSync(path.join(ROOT, "dist", "viewer", "viewer.html"), "utf8");
if (!viewer.includes("</head>")) throw new Error("dist/viewer/viewer.html has no </head>; build the viewer first.");
fs.writeFileSync(path.join(SITE, "index.html"), viewer.replace("</head>", `    ${meta}\n  </head>`));
fs.writeFileSync(path.join(SITE, ".nojekyll"), "");
const gallery = path.join(ROOT, "docs", "gallery");
if (fs.existsSync(gallery)) fs.cpSync(gallery, path.join(SITE, "gallery"), { recursive: true });
console.log(`_site ready${fs.existsSync(gallery) ? ` with ${fs.readdirSync(gallery).length} gallery files` : ""}`);
