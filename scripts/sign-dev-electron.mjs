// Signs the development copy of Electron (node_modules/electron/dist) again,
// with a local ad-hoc signature, after every install on a Mac.
//
// Why: macOS rejects the Electron 31.7.7 build that npm downloads (`spctl`
// says "notarization indicates this code has been revoked") and removes a
// fresh copy of Electron.app the moment it is first launched, so a new
// worktree could not start the app at all (seen 2026-12-01/02). A new
// signature gives the bundle a code hash macOS has not flagged. Only the
// development copy is touched: releases are built by electron-builder from its
// own download and signed with the Developer ID, never from this folder.
// CI skips it (GitHub Actions sets CI), and a failure never fails the install.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "node_modules", "electron", "dist", "Electron.app");

function main() {
  if (process.platform !== "darwin" || process.env.CI) return;
  if (!existsSync(app)) {
    console.warn(`sign-dev-electron: ${app} is missing; run \`node node_modules/electron/install.js\`, then \`node scripts/sign-dev-electron.mjs\`.`);
    return;
  }
  try {
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: ["ignore", "ignore", "pipe"] });
    console.log("sign-dev-electron: the development Electron.app is signed again (ad hoc), so macOS keeps it.");
  } catch (error) {
    const detail = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : String(error);
    console.warn(`sign-dev-electron: could not sign ${app} again (${detail}). If macOS removes it at launch, sign it by hand: codesign --force --deep --sign - "${app}"`);
  }
}

main();
