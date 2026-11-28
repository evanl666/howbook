import * as vitest from "vitest/config";

/** Tests live in test/; without this file vitest would inherit the web root from vite.config.ts. */
export default vitest.defineConfig({ test: { include: ["test/**/*.test.ts"] } });
