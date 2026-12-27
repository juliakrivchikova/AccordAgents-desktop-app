// How a file link names the home folder, the way a shell writes it: `~`,
// `$HOME` or `${HOME}`, alone or before a `/`. Agents link files under the home
// folder this way (`~/.gemini/config/mcp_config.json`). `~user` and other
// variables are not read: their value on the member's side is not known here.
const HOME_PREFIX_RE = /^(?:~|\$HOME|\$\{HOME\})(?=$|\/)/;

/** A path that names its own place (absolute, a Windows drive, or under the home folder), so it is never taken relative to a folder. */
export function isAnchoredFilePath(filePath: string): boolean {
  return filePath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(filePath) || HOME_PREFIX_RE.test(filePath);
}

// Names Windows allows, with at least one folder before the last one. A drive
// tells a path; without one a backslash may also escape, as in `page-\d.ts`,
// `a\.test.ts` or `src/a\_b.ts`, and such text is no path. After `.\` or `..\`
// a slash and a last name that starts with a dot are a path's.
const PATTERN = String.raw`\\(?:[)\]\s]|[dswb]\b)`;
const ESCAPE = String.raw`(?:${PATTERN}|\\\.(?![^\\]*\\))`;
const NAME = String.raw`[^\\/:*?"<>|]+`;
const WINDOWS_PATH_RE = new RegExp(
  String.raw`^(?:[A-Za-z]:|\.{1,2}(?=\\)(?!.*${PATTERN})|(?!.*(?:/|${ESCAPE}))${NAME})(?:[\\/]${NAME})+(?::\d+(?::\d+)?)?$`, "i"
);

/** A path as an agent on Windows writes it (`C:\app\a.ts:12`, `src\a.ts`,
 *  `/C:/app/a.ts`) with the slashes every system reads; other text as it is. */
export function windowsPathWithSlashes(target: string): string {
  const path = target.replace(/^\/(?=[A-Za-z]:[\\/])/, "");
  return WINDOWS_PATH_RE.test(path) ? path.replace(/\\/g, "/") : target;
}

/** The path with its leading home folder replaced by `homeDir`; any other path as it is. */
export function expandHomeFolder(filePath: string, homeDir: string): string {
  const match = HOME_PREFIX_RE.exec(filePath);
  return match && homeDir ? homeDir + filePath.slice(match[0].length) : filePath;
}
