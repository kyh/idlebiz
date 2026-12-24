import path from "node:path";
import { defineConfig } from "electron-vite";
import { testPackRoot } from "./scripts/env.ts";

const packRoot = testPackRoot() ?? null;

if (packRoot !== null && !path.isAbsolute(packRoot)) {
  throw new Error(`IDLEBIZ_TEST_PACK_ROOT names a save by its absolute path, not ${packRoot}`);
}

export default defineConfig({
  main: {
    build: {
      license: { fileName: "shell-packages.md" },
      outDir: ".output/app/shell",
      rolldownOptions: {
        input: { index: path.resolve(import.meta.dirname, "src/shell/index.ts") },
      },
    },
    define: { __IDLEBIZ_TEST_PACK_ROOT__: JSON.stringify(packRoot) },
  },
});
