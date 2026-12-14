// Bundles the desktop Electron main process, preload, and helper entrypoints
// into dist/main-bundle so packaged builds do not ship raw node_modules (except
// the native node-pty addon) while `npm run build:main` keeps tsc output in
// dist/main for unit and service tests.
import { build } from "esbuild";
import { cp, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const outdir = path.join(repoRoot, "dist", "main-bundle");

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const common = {
  bundle: true,
  format: "cjs",
  platform: "node",
  target: ["node20"],
  logLevel: "warning"
};

const entries = [
  {
    name: "launcher",
    entry: "src/main/launcher.ts",
    outfile: "main/launcher.js",
    external: ["electron", "./main", "./services/nativeProcessSupervisor", "./services/geminiMcpProxy"]
  },
  {
    name: "main",
    entry: "src/main/main.ts",
    outfile: "main/main.js",
    sourcemap: true,
    external: ["electron", "node-pty", "bufferutil", "utf-8-validate"]
  },
  {
    name: "nativeProcessSupervisor",
    entry: "src/main/services/nativeProcessSupervisor.ts",
    outfile: "main/services/nativeProcessSupervisor.js",
    external: ["electron"]
  },
  {
    name: "geminiMcpProxy",
    entry: "src/main/services/geminiMcpProxy.ts",
    outfile: "main/services/geminiMcpProxy.js",
    external: ["electron"]
  },
  {
    name: "terminalHost",
    entry: "src/main/terminal/terminalHost.ts",
    outfile: "main/terminal/terminalHost.js",
    external: ["electron", "node-pty"]
  },
  {
    name: "filterWorker",
    entry: "src/main/services/projectTree/filterWorker.ts",
    outfile: "main/services/projectTree/filterWorker.js",
    external: ["electron"]
  },
  {
    name: "preload",
    entry: "src/preload/index.ts",
    outfile: "preload/index.js",
    external: ["electron"]
  }
];

const sizes = [];
for (const item of entries) {
  const outfile = path.join(outdir, item.outfile);
  await build({
    ...common,
    entryPoints: [path.join(repoRoot, item.entry)],
    outfile,
    sourcemap: item.sourcemap ?? false,
    external: item.external
  });
  const info = await stat(outfile);
  sizes.push(`${item.name}=${(info.size / 1024).toFixed(0)}KB`);
}

for (const dir of ["appSkills", "prompts"]) {
  await cp(path.join(repoRoot, "src/main", dir), path.join(outdir, "main", dir), { recursive: true });
}

console.log(`[build-main-bundle] wrote ${outdir}: ${sizes.join(", ")}`);
