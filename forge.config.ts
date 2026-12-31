import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { FuseV1Options, FuseVersion } from "@electron/fuses";

const productName = "AccordAgents";
const assetsDir = path.resolve(__dirname, "assets");
const iconBasePath = path.join(assetsDir, "icon");
const iconPath = `${iconBasePath}.icns`;
const windowsIconPath = `${iconBasePath}.ico`;
const sqliteResourcePath = path.join(assetsDir, "sqlite");
// The headless Linux runtime a machine is installed with. It ships as a loose
// resource, never inside the asar: rsync copies real files to the machine and
// nothing inside an asar has a real path on disk. `npm run build` produces it.
const machinePayloadPath = path.resolve(__dirname, "dist", "machine");
// The User's own server program, installed on it over SSH the same way.
const hubPayloadPath = path.resolve(__dirname, "dist", "hub");
// The speech-to-text engines (scripts/build-whisper.mjs, build-tinyasr.mjs):
// programs the app runs, so they ship as real files beside the asar. macOS only.
const speechPayloadPaths = ["whisper", "tinyasr"].map((name) => path.resolve(__dirname, "dist", name));
// The native stdio<->HTTP MCP bridge Antigravity CLI (`agy`) starts for the
// app's tools (scripts/build-gemini-mcp-proxy.mjs), so an agy run does not
// start a whole Electron process. A program, so a real file beside the asar.
const geminiMcpProxyPayloadPath = path.resolve(__dirname, "dist", "gemini-mcp-proxy");
const geminiMcpProxyTarget = verifiedGeminiMcpProxyTarget();
const dmgBackgroundPath = path.join(assetsDir, "dmg-background.png");
const entitlementsPath = path.resolve(__dirname, "entitlements.mac.plist");
const entitlementsInheritPath = path.resolve(__dirname, "entitlements.mac.inherit.plist");
const appleCodesignIdentity = process.env.APPLE_CODESIGN_IDENTITY;
const appleSigningKeychain = process.env.SIGNING_KEYCHAIN || process.env.APPLE_KEYCHAIN;
const hasNotarizeCredentials = Boolean(
  process.env.APPLE_NOTARIZE_APPLE_ID &&
  process.env.APPLE_NOTARIZE_PASSWORD &&
  process.env.APPLE_TEAM_ID
);
const looseResourceSignSkipPattern = /\.(?:asar|bin|dat|icns|nib|pak)$/i;

function shouldSkipLooseResourceSigning(filePath: string): boolean {
  return looseResourceSignSkipPattern.test(filePath);
}

// Only the proxy the build verified ships: its stamp, written after it passed
// its self-check, names this source and this machine's platform and
// architecture. Anything else (a checkout without rustc, a stale build) ships
// without it, and the app runs the Electron proxy instead. Returns the
// stamp's platform-arch.
function verifiedGeminiMcpProxyTarget(): string | undefined {
  const binary = path.join(
    geminiMcpProxyPayloadPath,
    process.platform === "win32" ? "accordagents-gemini-mcp-proxy.exe" : "accordagents-gemini-mcp-proxy"
  );
  try {
    const stamp = JSON.parse(readFileSync(`${binary}.stamp`, "utf8")) as { source?: unknown; platform?: unknown; arch?: unknown };
    const source = createHash("sha256")
      .update(readFileSync(path.resolve(__dirname, "native", "gemini-mcp-proxy", "main.rs")))
      .digest("hex");
    if (!existsSync(binary) || stamp.source !== source || stamp.platform !== process.platform || stamp.arch !== process.arch) {
      return undefined;
    }
    return `${stamp.platform}-${stamp.arch}`;
  } catch {
    return undefined;
  }
}

// Whether this build is made from its own release tag; the app counts any
// other packaged build as one of the team's (src/main/services/teamDevice.ts).
// When git cannot tell, nothing is recorded and the build counts as a
// release: a wrong guess then miscounts one of our builds, never every
// installation. A release checks its stamp before it ships. The release
// check asks git the same way (scripts/packaging-boundary.mjs).
function builtFromReleaseTag(version: string): boolean | undefined {
  const git = (args: string[]) => execFileSync("git", args, { cwd: __dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let head: string;
  try {
    head = git(["rev-parse", "HEAD"]);
  } catch {
    return undefined;
  }
  try {
    return git(["rev-parse", "-q", "--verify", `refs/tags/v${version}^{commit}`]) === head;
  } catch {
    return false;
  }
}

const osxSignOptions = appleCodesignIdentity
  ? {
    identity: appleCodesignIdentity,
    ...(appleSigningKeychain ? { keychain: appleSigningKeychain } : {}),
    ignore: shouldSkipLooseResourceSigning,
    hardenedRuntime: true,
    gatekeeperAssess: false,
    optionsForFile: (filePath: string) => {
      const isTopLevelAppBundle = filePath.endsWith(`${productName}.app`);
      const isNestedAppBundle = !isTopLevelAppBundle && filePath.endsWith(".app");
      return {
        ...(isTopLevelAppBundle
          ? { entitlements: entitlementsPath }
          : isNestedAppBundle
            ? { entitlements: entitlementsInheritPath }
            : {}),
        hardenedRuntime: true
      };
    }
  }
  : undefined;

const osxNotarizeOptions = hasNotarizeCredentials
  ? {
    appleId: process.env.APPLE_NOTARIZE_APPLE_ID as string,
    appleIdPassword: process.env.APPLE_NOTARIZE_PASSWORD as string,
    teamId: process.env.APPLE_TEAM_ID as string
  }
  : undefined;

// The Windows installer is signed with the certificate whose thumbprint is in
// WINDOWS_SIGN_CERT_SHA1, which scripts/sign-windows-x64.mjs sets after it has
// signed the packaged app; the hook decides which files get our signature.
// Without a thumbprint the installer stays unsigned.
const windowsSignOptions = process.env.WINDOWS_SIGN_CERT_SHA1
  ? { hookModulePath: path.resolve(__dirname, "scripts", "windows-sign-file.cjs") }
  : undefined;

const config = {
  packagerConfig: {
    name: productName,
    executableName: productName,
    appBundleId: process.env.MACOS_BUNDLE_ID || "com.juliakrivchikova.accordagents",
    // node-pty's native parts run from real files: the terminal panel's host
    // loads pty.node and execs spawn-helper, which cannot be inside an asar.
    asar: process.platform === "win32"
      ? { unpack: path.join("**", "node_modules", "node-pty", "prebuilds", "win32-x64", "**", "*.{node,dll,exe}") }
      : { unpack: "**/node_modules/node-pty/prebuilds/darwin-*/{pty.node,spawn-helper}" },
    icon: process.platform === "win32" ? iconBasePath : iconPath,
    extraResource: [
      ...(process.platform === "win32" ? [sqliteResourcePath] : []),
      machinePayloadPath,
      hubPayloadPath,
      path.resolve(__dirname, "THIRD-PARTY-THEMES.md"),
      path.resolve(__dirname, "THIRD-PARTY-CODEX.md"),
      // A checkout without cmake or rustc builds no engine (and the release
      // check refuses such an app); packaging it anyway must not fail here.
      ...(process.platform === "darwin" ? speechPayloadPaths.filter((payload) => existsSync(payload)) : []),
      ...(geminiMcpProxyTarget ? [geminiMcpProxyPayloadPath] : [])
    ],
    extendInfo: {
      CFBundleDisplayName: productName,
      CFBundleName: productName,
      LSMinimumSystemVersion: "13.0",
      // macOS gives every process started from this binary the type this
      // plist names, before any of our code runs. The helpers it also runs
      // (the native process supervisor, agy's MCP proxy) would each check in
      // as a Foreground app and flash a Dock icon of their own, which the
      // Dock sometimes keeps as a second AccordAgents icon. They start
      // without one; the desktop makes itself a regular app first thing
      // (src/main/launcher.ts).
      LSUIElement: true,
      NSMicrophoneUsageDescription: "AccordAgents uses the microphone to dictate messages. Speech is recognized on this Mac."
    },
    ignore: [
      // Only runtime roots belong in the app; local worktrees and data must never ship.
      /^\/(?!(?:dist|node_modules)(?:\/|$)|package\.json$).+/,
      // The terminal panel's native module ships with its own platform's
      // ready-made binaries only (the Windows ones are 58 MB), and without
      // the sources it would be built from.
      ...(process.platform === "win32" ? [] : [
        /^\/node_modules\/node-pty\/prebuilds\/(?!darwin-)/,
        /^\/node_modules\/node-pty\/(?:src|deps|third_party|scripts|binding\.gyp)(?:\/|$)/
      ]),
      // Shipped as a loose resource instead (machinePayloadPath); keeping it in
      // the asar as well would ship the same 6 MB twice and still be unusable.
      /^\/dist\/machine(?:\/|$)/,
      /^\/dist\/hub(?:\/|$)/,
      /^\/dist\/(?:whisper|tinyasr)(?:\/|$)/,
      // The package step puts the bundle in as dist/main; its source map stays
      // outside the app (postPackage below).
      /^\/dist\/main-bundle(?:-sourcemaps)?(?:\/|$)/,
      /^\/dist\/gemini-mcp-proxy(?:\/|$)/,
      /^\/dist\/phone-tests(?:\/|$)/,
      /^\/dist\/renderer-tests(?:-|\/|$)/,
      /^\/dist\/codex-approval-renderer-test(?:\/|$)/,
      /^\/dist\/.*\.d\.ts$/,
      /\/(?:test|tests|__tests__)(?:\/|$)/,
      /\/[^/]+\.test\.(?:[cm]?js)$/,
      /^\/node_modules\/\.vite(?:\/|$)/,
      /\.tsbuildinfo$/
    ],
    ...(osxSignOptions ? { osxSign: osxSignOptions } : {}),
    ...(osxNotarizeOptions ? { osxNotarize: osxNotarizeOptions } : {})
  },
  hooks: {
    packageAfterCopy: async (_config: unknown, buildPath: string, _electronVersion: string, platform: string, arch: string) => {
      // The proxy was built for this machine; another target would get a
      // program it cannot run.
      if (geminiMcpProxyTarget && geminiMcpProxyTarget !== `${platform}-${arch}`) {
        throw new Error(`dist/gemini-mcp-proxy was built for ${geminiMcpProxyTarget}, not ${platform}-${arch}: package on a ${platform}-${arch} machine, or remove dist/gemini-mcp-proxy to package without it.`);
      }
      const { readFile, writeFile } = await import("node:fs/promises");
      // The app runs the main-process bundle, never tsc's output; a bundle
      // that is missing, stale or short of an entry stops the build.
      const { installMainBundle } = await import("./scripts/main-bundle.cjs");
      await installMainBundle(__dirname, path.join(buildPath, "dist", "main"));
      const { version } = JSON.parse(await readFile(path.join(buildPath, "package.json"), "utf8")) as { version: string };
      const fromReleaseTag = builtFromReleaseTag(version);
      await writeFile(
        path.join(buildPath, "dist", "main", "build-info.json"),
        `${JSON.stringify(fromReleaseTag === undefined ? {} : { fromReleaseTag })}\n`
      );
    },
    // npm leaves node-pty's spawn-helper without the execute bit, and every
    // terminal fails to start without it. Set before signing and before the
    // asar step copies it out unpacked.
    packageAfterPrune: async (_config: unknown, buildPath: string, _electronVersion: string, platform: string) => {
      // Everything else the main process uses is inside its bundle.
      const { pruneRuntimeNodeModules } = await import("./scripts/main-bundle.cjs");
      await pruneRuntimeNodeModules(buildPath);
      if (platform !== "darwin") return;
      const { chmod, readdir } = await import("node:fs/promises");
      const prebuilds = path.join(buildPath, "node_modules", "node-pty", "prebuilds");
      for (const entry of await readdir(prebuilds).catch(() => [] as string[])) {
        if (!entry.startsWith("darwin-")) continue;
        await chmod(path.join(prebuilds, entry, "spawn-helper"), 0o755);
      }
    },
    // The main process's source map, kept out of the app: beside it, as
    // <package>-main.js.map.
    postPackage: async (_config: unknown, { outputPaths }: { outputPaths: string[] }) => {
      const { copyFile } = await import("node:fs/promises");
      const { SOURCEMAP_DIR } = await import("./scripts/main-bundle.cjs");
      for (const outputPath of outputPaths) {
        await copyFile(path.join(__dirname, SOURCEMAP_DIR, "main", "main.js.map"), `${outputPath}-main.js.map`);
      }
    }
  },
  // node-pty ships ready-made N-API binaries for Windows and macOS, so it is
  // never rebuilt; it is the app's only native production dependency. A
  // rebuild would also put a build/Release copy ahead of the prebuild.
  rebuildConfig: { onlyModules: [] },
  makers: [
    new MakerZIP({}, ["darwin"]),
    new MakerDMG({
      icon: iconPath,
      title: productName,
      background: dmgBackgroundPath,
      iconSize: 96,
      format: "ULFO",
      additionalDMGOptions: {
        "background-color": "#f4f7fa",
        window: {
          size: {
            width: 658,
            height: 498
          }
        }
      },
      contents: (options) => [
        {
          x: 182,
          y: 300,
          type: "file",
          path: options.appPath
        },
        {
          x: 476,
          y: 300,
          type: "link",
          path: "/Applications"
        }
      ]
    }, ["darwin"]),
    new MakerSquirrel({
      setupIcon: windowsIconPath,
      ...(windowsSignOptions ? { windowsSign: windowsSignOptions } : {})
    }, ["win32"])
  ],
  plugins: [
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true
    })
  ],
  publishers: []
};

export default config;
