import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { homedir, platform as currentPlatform } from "node:os";
import path from "node:path";
import {
  defaultRevealLabelForPlatform,
  FILE_EDITOR_IDS,
  FILE_EDITOR_LABELS,
  type FileEditorId
} from "../../shared/fileEditors";
import type { FileOpenTargets } from "../../shared/types";
import { commandEnvironment, ensureLoginShellEnvPrimed } from "./command";

export interface EditorOpenRequest {
  filePath: string;
  line?: number;
  column?: number;
  /** A folder: the editor opens it as a project, with no line to go to. */
  folder?: boolean;
}

export type EditorOpenResult =
  | { opened: true; lineNavigationSupported: boolean }
  | { opened: false; message: string };

export interface FileEditorLauncher {
  listAvailableTargets(): Promise<FileOpenTargets>;
  openFile(editorId: FileEditorId, request: EditorOpenRequest): Promise<EditorOpenResult>;
}

type EditorFamily = "cursor" | "vscode" | "colon" | "jetbrains" | "xcode";

interface EditorSpec {
  id: FileEditorId;
  family: EditorFamily;
  mac?: {
    appPattern: RegExp;
    bundleRelPaths: string[];
    includeToolbox?: boolean;
  };
  win?: {
    pathCommands: string[];
    relativePaths?: string[];
    dirScan?: { subdirs: string[]; pattern: RegExp; exeRelPaths: string[] };
  };
  linux?: {
    pathCommands: string[];
    fixedPaths?: string[];
    optScan?: { pattern: RegExp; relPath: string };
    skipSbin?: boolean;
  };
}

function jetbrainsSpec(
  id: FileEditorId,
  appPrefix: string,
  bin: string,
  linuxExtraCommands: string[] = [],
  winSubdirs: string[] = ["JetBrains", ""]
): EditorSpec {
  const escaped = appPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    id,
    family: "jetbrains",
    mac: {
      appPattern: new RegExp(`^${escaped}.*\\.app$`, "i"),
      bundleRelPaths: [path.join("Contents", "MacOS", bin)],
      includeToolbox: true
    },
    win: {
      pathCommands: [`${bin}64.exe`, `${bin}.exe`],
      dirScan: {
        subdirs: winSubdirs,
        pattern: new RegExp(`^${escaped}`, "i"),
        exeRelPaths: [path.join("bin", `${bin}64.exe`), path.join("bin", `${bin}.exe`)]
      }
    },
    linux: {
      pathCommands: [bin, `${bin}.sh`, ...linuxExtraCommands],
      fixedPaths: [
        path.join(".local", "share", "JetBrains", "Toolbox", "scripts", bin),
        `/snap/bin/${id}`
      ],
      optScan: { pattern: new RegExp(`^(${bin}|${escaped.replace(/\s+/g, "[-_ ]?")})`, "i"), relPath: path.join("bin", `${bin}.sh`) }
    }
  };
}

const EDITOR_SPECS: Record<FileEditorId, EditorSpec> = {
  cursor: {
    id: "cursor",
    family: "cursor",
    mac: { appPattern: /^Cursor\.app$/i, bundleRelPaths: [path.join("Contents", "Resources", "app", "bin", "cursor")] },
    win: { pathCommands: ["Cursor.exe"], relativePaths: [path.join("cursor", "Cursor.exe")] },
    linux: { pathCommands: ["cursor"], fixedPaths: ["/usr/bin/cursor", "/snap/bin/cursor"] }
  },
  vscode: {
    id: "vscode",
    family: "vscode",
    mac: { appPattern: /^Visual Studio Code\.app$/i, bundleRelPaths: [path.join("Contents", "Resources", "app", "bin", "code")] },
    win: { pathCommands: ["Code.exe"], relativePaths: [path.join("Microsoft VS Code", "Code.exe")] },
    linux: { pathCommands: ["code"], fixedPaths: ["/snap/bin/code"] }
  },
  "vscode-insiders": {
    id: "vscode-insiders",
    family: "vscode",
    mac: {
      appPattern: /^Visual Studio Code - Insiders\.app$/i,
      bundleRelPaths: [
        path.join("Contents", "Resources", "app", "bin", "code-insiders"),
        path.join("Contents", "Resources", "app", "bin", "code")
      ]
    },
    win: { pathCommands: ["Code - Insiders.exe"], relativePaths: [path.join("Microsoft VS Code Insiders", "Code - Insiders.exe")] },
    linux: { pathCommands: ["code-insiders"], fixedPaths: ["/snap/bin/code-insiders"] }
  },
  windsurf: {
    id: "windsurf",
    family: "vscode",
    mac: { appPattern: /^Windsurf\.app$/i, bundleRelPaths: [path.join("Contents", "Resources", "app", "bin", "windsurf")] },
    win: { pathCommands: ["Windsurf.exe"], relativePaths: [path.join("Windsurf", "Windsurf.exe")] },
    linux: { pathCommands: ["windsurf"], fixedPaths: ["/usr/bin/windsurf"] }
  },
  vscodium: {
    id: "vscodium",
    family: "vscode",
    mac: { appPattern: /^VSCodium\.app$/i, bundleRelPaths: [path.join("Contents", "Resources", "app", "bin", "codium")] },
    win: { pathCommands: ["VSCodium.exe"], relativePaths: [path.join("VSCodium", "VSCodium.exe")] },
    linux: { pathCommands: ["codium"], fixedPaths: ["/snap/bin/codium"] }
  },
  "antigravity-ide": {
    id: "antigravity-ide",
    family: "vscode",
    mac: { appPattern: /^Antigravity IDE\.app$/i, bundleRelPaths: [path.join("Contents", "Resources", "app", "bin", "antigravity-ide")] },
    win: { pathCommands: ["Antigravity IDE.exe"], relativePaths: [path.join("Antigravity IDE", "Antigravity IDE.exe")] },
    linux: { pathCommands: ["antigravity-ide", "agy-ide"] }
  },
  zed: {
    id: "zed",
    family: "colon",
    mac: { appPattern: /^Zed.*\.app$/i, bundleRelPaths: [path.join("Contents", "MacOS", "cli")] },
    win: { pathCommands: ["zed.exe"], relativePaths: [path.join("Zed", "bin", "zed.exe"), path.join("Zed", "Zed.exe")] },
    linux: { pathCommands: ["zeditor", "zed"], skipSbin: true }
  },
  "sublime-text": {
    id: "sublime-text",
    family: "colon",
    mac: { appPattern: /^Sublime Text.*\.app$/i, bundleRelPaths: [path.join("Contents", "SharedSupport", "bin", "subl")] },
    win: { pathCommands: ["subl.exe"], relativePaths: [path.join("Sublime Text", "subl.exe"), path.join("Sublime Text 3", "subl.exe")] },
    linux: { pathCommands: ["subl"], fixedPaths: ["/opt/sublime_text/sublime_text"] }
  },
  "intellij-idea": jetbrainsSpec("intellij-idea", "IntelliJ IDEA", "idea", ["intellij-idea", "intellij-idea-ultimate", "intellij-idea-community"]),
  webstorm: jetbrainsSpec("webstorm", "WebStorm", "webstorm"),
  pycharm: jetbrainsSpec("pycharm", "PyCharm", "pycharm", ["pycharm-professional", "pycharm-community"]),
  goland: jetbrainsSpec("goland", "GoLand", "goland"),
  phpstorm: jetbrainsSpec("phpstorm", "PhpStorm", "phpstorm"),
  rubymine: jetbrainsSpec("rubymine", "RubyMine", "rubymine"),
  clion: jetbrainsSpec("clion", "CLion", "clion"),
  rider: jetbrainsSpec("rider", "Rider", "rider"),
  rustrover: jetbrainsSpec("rustrover", "RustRover", "rustrover"),
  "android-studio": jetbrainsSpec("android-studio", "Android Studio", "studio", ["android-studio"], ["Android", "Google", "JetBrains", ""]),
  xcode: {
    id: "xcode",
    family: "xcode",
    mac: { appPattern: /^Xcode.*\.app$/i, bundleRelPaths: [path.join("Contents", "Developer", "usr", "bin", "xed")] }
  }
};

type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;
type StatFn = typeof stat;
type AccessFn = typeof access;
type ReaddirFn = typeof readdir;
type PrimeLoginShellEnvFn = typeof ensureLoginShellEnvPrimed;

export interface FileEditorLauncherDependencies {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  spawn?: SpawnFn;
  stat?: StatFn;
  access?: AccessFn;
  readdir?: ReaddirFn;
  primeLoginShellEnv?: PrimeLoginShellEnvFn;
}

export class FileEditorLauncherService implements FileEditorLauncher {
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;
  private readonly spawnProcess: SpawnFn;
  private readonly statPath: StatFn;
  private readonly accessPath: AccessFn;
  private readonly readDir: ReaddirFn;
  private readonly primeLoginShellEnv: PrimeLoginShellEnvFn;

  constructor(private readonly deps: FileEditorLauncherDependencies = {}) {
    this.platform = deps.platform ?? currentPlatform();
    this.homeDir = deps.homeDir ?? homedir();
    this.spawnProcess = deps.spawn ?? spawn;
    this.statPath = deps.stat ?? stat;
    this.accessPath = deps.access ?? access;
    this.readDir = deps.readdir ?? readdir;
    this.primeLoginShellEnv = deps.primeLoginShellEnv ?? ensureLoginShellEnvPrimed;
  }

  async listAvailableTargets(): Promise<FileOpenTargets> {
    await this.primeLoginShellEnv().catch(() => undefined);
    const env = { ...commandEnvironment(), ...this.deps.env };
    const checks = await Promise.all(
      FILE_EDITOR_IDS.map(async (id) => ((await this.resolveLauncher(id, env)) ? id : undefined))
    );
    return {
      editors: checks.filter((id): id is FileEditorId => Boolean(id)),
      revealLabel: defaultRevealLabelForPlatform(this.platform)
    };
  }

  async openFile(editorId: FileEditorId, request: EditorOpenRequest): Promise<EditorOpenResult> {
    const label = FILE_EDITOR_LABELS[editorId];
    const what = request.folder ? "folder" : "file";
    if (!isAbsoluteForPlatform(request.filePath, this.platform)) {
      return { opened: false, message: `Could not open the ${what} in ${label}: path must be absolute.` };
    }
    await this.primeLoginShellEnv().catch(() => undefined);
    const env = { ...commandEnvironment(), ...this.deps.env };
    const command = await this.resolveLauncher(editorId, env);
    if (!command) {
      return {
        opened: false,
        message: `${label} was not found on this computer. Choose another app in Settings.`
      };
    }

    const { args, lineNavigationSupported } = buildEditorLaunchArgs(editorId, request);
    try {
      await this.launchDetached(command, args, env);
      return { opened: true, lineNavigationSupported };
    } catch (error) {
      return {
        opened: false,
        message: `Could not open the ${what} in ${label}: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  private async resolveLauncher(editorId: FileEditorId, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    const spec = EDITOR_SPECS[editorId];
    const candidates = await this.candidatesFor(spec, env);
    for (const candidate of candidates) {
      if (await this.isUsableFile(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  private async candidatesFor(spec: EditorSpec, env: NodeJS.ProcessEnv): Promise<string[]> {
    if (this.platform === "darwin") {
      if (!spec.mac) return [];
      const roots = ["/Applications", path.join(this.homeDir, "Applications")];
      if (spec.mac.includeToolbox) {
        roots.push(path.join(this.homeDir, "Applications", "JetBrains Toolbox"));
      }
      const candidates: string[] = [];
      for (const root of roots) {
        for (const appPath of await this.matchDirectoryEntries(root, spec.mac.appPattern)) {
          for (const rel of spec.mac.bundleRelPaths) {
            candidates.push(path.join(appPath, rel));
          }
        }
      }
      return candidates;
    }

    if (this.platform === "win32") {
      if (!spec.win) return [];
      const candidates: string[] = [];
      for (const command of spec.win.pathCommands) {
        const found = await this.findOnPath(command, env.PATH, false);
        if (found) candidates.push(found);
      }
      const roots = [
        env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Programs") : undefined,
        env.ProgramFiles,
        env["ProgramFiles(x86)"]
      ].filter((item): item is string => Boolean(item));
      for (const root of roots) {
        for (const rel of spec.win.relativePaths ?? []) {
          candidates.push(path.join(root, rel));
        }
        if (spec.win.dirScan) {
          for (const subdir of spec.win.dirScan.subdirs) {
            const scanRoot = subdir ? path.join(root, subdir) : root;
            for (const dir of await this.matchDirectoryEntries(scanRoot, spec.win.dirScan.pattern)) {
              for (const exeRel of spec.win.dirScan.exeRelPaths) {
                candidates.push(path.join(dir, exeRel));
              }
            }
          }
        }
      }
      return candidates;
    }

    if (!spec.linux) return [];
    const candidates: string[] = [];
    for (const command of spec.linux.pathCommands) {
      const found = await this.findOnPath(command, env.PATH, Boolean(spec.linux.skipSbin));
      if (found) candidates.push(found);
    }
    for (const fixed of spec.linux.fixedPaths ?? []) {
      candidates.push(fixed.startsWith("/") ? fixed : path.join(this.homeDir, fixed));
    }
    if (spec.linux.optScan) {
      for (const dir of await this.matchDirectoryEntries("/opt", spec.linux.optScan.pattern)) {
        candidates.push(path.join(dir, spec.linux.optScan.relPath));
      }
    }
    return candidates;
  }

  private async findOnPath(command: string, rawPath: string | undefined, skipSbin: boolean): Promise<string | undefined> {
    const delimiter = this.platform === "win32" ? ";" : path.delimiter;
    for (const segment of (rawPath ?? "").split(delimiter)) {
      const trimmed = segment.trim();
      if (!trimmed) continue;
      if (skipSbin && /(^|\/)sbin$/.test(trimmed)) continue;
      const candidate = path.join(trimmed, command);
      if (await this.isUsableFile(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  private async matchDirectoryEntries(root: string, pattern: RegExp): Promise<string[]> {
    try {
      const entries = await this.readDir(root, { withFileTypes: true });
      return entries
        .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && pattern.test(entry.name))
        .map((entry) => path.join(root, entry.name))
        .sort((left, right) => right.localeCompare(left));
    } catch {
      return [];
    }
  }

  private async isUsableFile(filePath: string): Promise<boolean> {
    if (this.platform === "win32" && isWindowsCommandShim(filePath)) {
      return false;
    }
    try {
      const info = await this.statPath(filePath);
      if (!info.isFile()) return false;
      if (this.platform !== "win32") {
        await this.accessPath(filePath, constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  }

  private async launchDetached(command: string, args: string[], baseEnv: NodeJS.ProcessEnv): Promise<void> {
    const env = stripInheritedEditorEnv(baseEnv);
    await new Promise<void>((resolve, reject) => {
      const child = this.spawnProcess(command, args, {
        detached: true,
        stdio: "ignore",
        shell: false,
        env
      });
      let settled = false;
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve();
      });
    });
  }
}

export function buildEditorLaunchArgs(
  editorId: FileEditorId,
  request: EditorOpenRequest
): { args: string[]; lineNavigationSupported: boolean } {
  const family = EDITOR_SPECS[editorId].family;
  if (request.folder) {
    return { args: family === "cursor" ? ["--classic", request.filePath] : [request.filePath], lineNavigationSupported: false };
  }
  const line = isPositiveInteger(request.line) ? request.line : undefined;
  const column = line && isPositiveInteger(request.column) ? request.column : undefined;

  switch (family) {
    case "cursor": {
      if (line) {
        return { args: ["--classic", "--goto", `${request.filePath}:${line}:${column ?? 1}`], lineNavigationSupported: true };
      }
      return { args: ["--classic", request.filePath], lineNavigationSupported: false };
    }
    case "vscode": {
      if (line) {
        return { args: ["--goto", `${request.filePath}:${line}:${column ?? 1}`], lineNavigationSupported: true };
      }
      return { args: [request.filePath], lineNavigationSupported: false };
    }
    case "colon": {
      if (line) {
        return {
          args: [column ? `${request.filePath}:${line}:${column}` : `${request.filePath}:${line}`],
          lineNavigationSupported: true
        };
      }
      return { args: [request.filePath], lineNavigationSupported: false };
    }
    case "jetbrains": {
      // JetBrains IDEs can focus/select bare file opens without showing an editor tab; --line 1 forces the editor open.
      const args = ["--line", String(line ?? 1)];
      if (line && column) {
        args.push("--column", String(Math.max(0, column - 1)));
      }
      args.push(request.filePath);
      return { args, lineNavigationSupported: Boolean(line) };
    }
    case "xcode": {
      if (line) {
        return { args: ["--line", String(line), request.filePath], lineNavigationSupported: true };
      }
      return { args: [request.filePath], lineNavigationSupported: false };
    }
  }
}

export function isWindowsCommandShim(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  return extension === ".bat" || extension === ".cmd";
}

function stripInheritedEditorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned = { ...env };
  delete cleaned.VSCODE_IPC_HOOK_CLI;
  delete cleaned.ELECTRON_RUN_AS_NODE;
  delete cleaned.NODE_OPTIONS;
  return cleaned;
}

function isAbsoluteForPlatform(filePath: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? path.win32.isAbsolute(filePath) : path.posix.isAbsolute(filePath);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}
