import type { LocalFileOpenAction, RepoFileOpenAction } from "./types/files";
import type { AppText } from "./i18n/appText";

export const FILE_EDITOR_IDS = [
  "cursor",
  "vscode",
  "vscode-insiders",
  "windsurf",
  "vscodium",
  "antigravity-ide",
  "zed",
  "sublime-text",
  "intellij-idea",
  "webstorm",
  "pycharm",
  "goland",
  "phpstorm",
  "rubymine",
  "clion",
  "rider",
  "rustrover",
  "android-studio",
  "xcode"
] as const;

export type FileEditorId = (typeof FILE_EDITOR_IDS)[number];

export const FILE_EDITOR_LABELS: Record<FileEditorId, string> = {
  cursor: "Cursor",
  vscode: "Visual Studio Code",
  "vscode-insiders": "Visual Studio Code Insiders",
  windsurf: "Windsurf",
  vscodium: "VSCodium",
  "antigravity-ide": "Antigravity IDE",
  zed: "Zed",
  "sublime-text": "Sublime Text",
  "intellij-idea": "IntelliJ IDEA",
  webstorm: "WebStorm",
  pycharm: "PyCharm",
  goland: "GoLand",
  phpstorm: "PhpStorm",
  rubymine: "RubyMine",
  clion: "CLion",
  rider: "Rider",
  rustrover: "RustRover",
  "android-studio": "Android Studio",
  xcode: "Xcode"
};

const FILE_EDITOR_ID_SET: ReadonlySet<string> = new Set(FILE_EDITOR_IDS);

export const DEFAULT_REVEAL_LABEL = "Reveal in file manager";

export function isFileEditorId(value: unknown): value is FileEditorId {
  return typeof value === "string" && FILE_EDITOR_ID_SET.has(value);
}

export function isLocalFileOpenAction(value: unknown): value is LocalFileOpenAction {
  return value === "open" || value === "reveal" || isFileEditorId(value);
}

export function isRepoFileOpenAction(value: unknown): value is RepoFileOpenAction {
  return value === "panel" || isLocalFileOpenAction(value);
}

export function defaultRevealLabelForPlatform(platform: string): AppText {
  if (platform === "darwin") return "Reveal in Finder";
  if (platform === "win32") return "Show in File Explorer";
  return DEFAULT_REVEAL_LABEL;
}

export function fileOpenActionLabel(action: RepoFileOpenAction, revealLabel = DEFAULT_REVEAL_LABEL): string {
  if (action === "panel") return "Open in side panel";
  if (action === "open") return "Open with default app";
  if (action === "reveal") return revealLabel;
  return `Open in ${FILE_EDITOR_LABELS[action]}`;
}
