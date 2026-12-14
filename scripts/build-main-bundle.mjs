// Builds dist/main-bundle, the main-process code the app ships (see
// scripts/main-bundle.cjs), from a clean directory.
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { BUNDLE_DIR, SOURCEMAP_DIR, writeMainBundle } = createRequire(import.meta.url)("./main-bundle.cjs");

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { files, sourcemaps, externals } = await writeMainBundle(repoRoot);

const entries = [...externals.keys()].map((output) => `${output}=${Math.round(files.get(output).byteLength / 1024)}KB`);
const runtimeImports = [...new Set([...externals.values()].flat())].filter((specifier) => !isBuiltin(specifier));
console.log(`[build-main-bundle] ${BUNDLE_DIR}: ${files.size} files (${entries.join(", ")}); source maps in ${SOURCEMAP_DIR}: ${[...sourcemaps.keys()].join(", ")}; required at run time: ${runtimeImports.join(", ")}`);
