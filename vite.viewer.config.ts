import * as path from "node:path";
import react from "@vitejs/plugin-react";
import * as vite from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/** The exported viewer: one self-contained HTML file the server fills with a book or flow. */
export default vite.defineConfig({
  root: "web",
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: path.resolve("dist/viewer"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: path.resolve("web/viewer.html") },
  },
});
