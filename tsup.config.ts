import * as tsup from "tsup";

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
});
