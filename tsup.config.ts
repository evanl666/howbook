import * as fs from "node:fs";
import * as tsup from "tsup";

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as { version: string };

export default tsup.defineConfig({
  entry: { cli: "src/cli.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  outDir: "dist",
  clean: false,
  splitting: false,
  sourcemap: false,
  banner: { js: "" },
  define: { __HOWBOOK_VERSION__: JSON.stringify(pkg.version) },
});
