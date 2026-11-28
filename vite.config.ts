import * as path from "node:path";
import react from "@vitejs/plugin-react";
import * as vite from "vite";

/** Port the API server listens on during development (`npm run dev`). */
const DEV_API_PORT = 4478;

export default vite.defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: path.resolve("dist/web"), emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { proxy: { "/api": `http://127.0.0.1:${DEV_API_PORT}` } },
});
