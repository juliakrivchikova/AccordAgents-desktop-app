import { readFile } from "node:fs/promises";
import path from "node:path";

/** Vite's `import text from "./file?raw"`, for the tests esbuild bundles. */
export const rawText = {
  name: "raw-text",
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, ({ path: file, resolveDir }) => ({ path: path.resolve(resolveDir, file.slice(0, -"?raw".length)), namespace: "raw-text" }));
    build.onLoad({ filter: /.*/, namespace: "raw-text" }, async ({ path: file }) => ({ contents: await readFile(file, "utf8"), loader: "text" }));
  }
};
