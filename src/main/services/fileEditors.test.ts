import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import path from "node:path";
import test from "node:test";
import {
  buildEditorLaunchArgs,
  FileEditorLauncherService,
  isWindowsCommandShim
} from "./fileEditors";

test("buildEditorLaunchArgs formats line and column flags per editor family", () => {
  assert.deepEqual(
    buildEditorLaunchArgs("cursor", { filePath: "/repo/src/a.ts", line: 12, column: 4 }),
    { args: ["--classic", "--goto", "/repo/src/a.ts:12:4"], lineNavigationSupported: true }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("cursor", { filePath: "/repo/src/a.ts" }),
    { args: ["--classic", "/repo/src/a.ts"], lineNavigationSupported: false }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("vscode", { filePath: "/repo/src/a.ts", line: 7 }),
    { args: ["--goto", "/repo/src/a.ts:7:1"], lineNavigationSupported: true }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("vscode", { filePath: "/repo/src/a.ts" }),
    { args: ["/repo/src/a.ts"], lineNavigationSupported: false }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("zed", { filePath: "/repo/src/a.ts", line: 9, column: 3 }),
    { args: ["/repo/src/a.ts:9:3"], lineNavigationSupported: true }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("sublime-text", { filePath: "/repo/src/a.ts", line: 9 }),
    { args: ["/repo/src/a.ts:9"], lineNavigationSupported: true }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("intellij-idea", { filePath: "/repo/src/a.ts", line: 12, column: 4 }),
    { args: ["--line", "12", "--column", "3", "/repo/src/a.ts"], lineNavigationSupported: true }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("webstorm", { filePath: "/repo/README.md" }),
    { args: ["--line", "1", "/repo/README.md"], lineNavigationSupported: false }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("webstorm", { filePath: "/repo/src/a.ts", line: -1, column: 4 }),
    { args: ["--line", "1", "/repo/src/a.ts"], lineNavigationSupported: false }
  );
  assert.deepEqual(
    buildEditorLaunchArgs("xcode", { filePath: "/repo/App.swift", line: 22, column: 5 }),
    { args: ["--line", "22", "/repo/App.swift"], lineNavigationSupported: true }
  );
});

test("macOS detection finds installed app bundles and Toolbox IDEs without matching Antigravity agent manager", async () => {
  const dirs = new Map<string, string[]>([
    ["/Applications", ["Cursor.app", "Zed.app", "Xcode.app", "Antigravity.app"]],
    ["/Users/test/Applications", ["WebStorm.app"]],
    ["/Users/test/Applications/JetBrains Toolbox", ["IntelliJ IDEA 2025.3.2.app"]]
  ]);
  const executables = new Set([
    "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
    "/Applications/Zed.app/Contents/MacOS/cli",
    "/Applications/Xcode.app/Contents/Developer/usr/bin/xed",
    "/Users/test/Applications/WebStorm.app/Contents/MacOS/webstorm",
    "/Users/test/Applications/JetBrains Toolbox/IntelliJ IDEA 2025.3.2.app/Contents/MacOS/idea"
  ]);

  const launcher = new FileEditorLauncherService({
    platform: "darwin",
    homeDir: "/Users/test",
    env: { PATH: "/usr/local/bin" },
    primeLoginShellEnv: async () => ({}),
    readdir: (async (dirPath: string) => {
      const names = dirs.get(dirPath) ?? [];
      return names.map((name) => ({ name, isDirectory: () => true, isSymbolicLink: () => false })) as any;
    }) as any,
    stat: (async (target: string) => {
      if (executables.has(target)) return { isFile: () => true } as any;
      throw new Error("ENOENT");
    }) as any,
    access: (async (target: string) => {
      if (!executables.has(target)) throw new Error("EACCES");
    }) as any
  });

  const targets = await launcher.listAvailableTargets();
  assert.deepEqual(targets, {
    editors: ["cursor", "zed", "intellij-idea", "webstorm", "xcode"],
    revealLabel: "Reveal in Finder"
  });
});

test("Windows detection skips .cmd/.bat shims and finds real .exe launchers", async () => {
  assert.equal(isWindowsCommandShim("C:\\Tools\\code.cmd"), true);
  assert.equal(isWindowsCommandShim("C:\\Tools\\idea.bat"), true);
  assert.equal(isWindowsCommandShim("C:\\Tools\\Code.exe"), false);

  const executables = new Set([
    "C:\\Users\\oleg\\AppData\\Local\\Programs\\cursor\\Cursor.exe",
    "C:\\Program Files\\JetBrains\\WebStorm 2025.3\\bin\\webstorm64.exe"
  ]);

  const launcher = new FileEditorLauncherService({
    platform: "win32",
    homeDir: "C:\\Users\\oleg",
    env: {
      PATH: "C:\\Tools",
      LOCALAPPDATA: "C:\\Users\\oleg\\AppData\\Local",
      ProgramFiles: "C:\\Program Files"
    },
    primeLoginShellEnv: async () => ({}),
    readdir: (async (dirPath: string) => {
      if (dirPath === path.join("C:\\Program Files", "JetBrains")) {
        return [{ name: "WebStorm 2025.3", isDirectory: () => true, isSymbolicLink: () => false }] as any;
      }
      return [];
    }) as any,
    stat: (async (target: string) => {
      const normalized = target.replace(/\//g, "\\");
      if (executables.has(normalized)) return { isFile: () => true } as any;
      throw new Error("ENOENT");
    }) as any
  });

  const targets = await launcher.listAvailableTargets();
  assert.deepEqual(targets, {
    editors: ["cursor", "webstorm"],
    revealLabel: "Show in File Explorer"
  });
});

test("Linux detection skips OpenZFS /usr/sbin/zed while finding user editors", async () => {
  const executables = new Set(["/usr/sbin/zed", "/usr/bin/code"]);
  const launcher = new FileEditorLauncherService({
    platform: "linux",
    homeDir: "/home/oleg",
    env: { PATH: "/usr/sbin:/usr/bin" },
    primeLoginShellEnv: async () => ({}),
    readdir: (async () => []) as any,
    stat: (async (target: string) => {
      if (executables.has(target)) return { isFile: () => true } as any;
      throw new Error("ENOENT");
    }) as any,
    access: (async (target: string) => {
      if (!executables.has(target)) throw new Error("EACCES");
    }) as any
  });

  const targets = await launcher.listAvailableTargets();
  assert.deepEqual(targets, {
    editors: ["vscode"],
    revealLabel: "Reveal in file manager"
  });
});

test("openFile spawns detached without shell, strips inherited VS Code env, and reports missing editors", async () => {
  const spawns: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  let unreffed = false;
  const cursorBin = "/Applications/Cursor.app/Contents/Resources/app/bin/cursor";

  const launcher = new FileEditorLauncherService({
    platform: "darwin",
    homeDir: "/Users/test",
    env: {
      PATH: "/usr/bin",
      VSCODE_IPC_HOOK_CLI: "/tmp/ipc.sock",
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: "--max-old-space-size=4096"
    },
    primeLoginShellEnv: async () => ({}),
    readdir: (async (dirPath: string) => {
      if (dirPath === "/Applications") {
        return [{ name: "Cursor.app", isDirectory: () => true, isSymbolicLink: () => false }] as any;
      }
      return [];
    }) as any,
    stat: (async (target: string) => {
      if (target === cursorBin) return { isFile: () => true } as any;
      throw new Error("ENOENT");
    }) as any,
    access: (async (target: string) => {
      if (target !== cursorBin) throw new Error("EACCES");
    }) as any,
    spawn: (command, args, options) => {
      spawns.push({ command, args, options });
      const child = new EventEmitter() as ChildProcess;
      child.unref = () => { unreffed = true; return child; };
      queueMicrotask(() => child.emit("spawn"));
      return child;
    }
  });

  const ok = await launcher.openFile("cursor", { filePath: "/repo/src/index.ts", line: 14, column: 2 });
  assert.deepEqual(ok, { opened: true, lineNavigationSupported: true });
  assert.equal(unreffed, true);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0]?.command, cursorBin);
  assert.deepEqual(spawns[0]?.args, ["--classic", "--goto", "/repo/src/index.ts:14:2"]);
  assert.equal(spawns[0]?.options.shell, false);
  assert.equal(spawns[0]?.options.detached, true);
  assert.equal(spawns[0]?.options.env?.VSCODE_IPC_HOOK_CLI, undefined);
  assert.equal(spawns[0]?.options.env?.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(spawns[0]?.options.env?.NODE_OPTIONS, undefined);

  const missing = await launcher.openFile("webstorm", { filePath: "/repo/src/index.ts" });
  assert.equal(missing.opened, false);
  assert.match(missing.message, /WebStorm was not found/);

  const relative = await launcher.openFile("cursor", { filePath: "-flag.ts" });
  assert.equal(relative.opened, false);
  assert.match(relative.message, /must be absolute/);
});
