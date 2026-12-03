// How a file link names the home folder, the way a shell writes it: `~`,
// `$HOME` or `${HOME}`, alone or before a `/`. Agents link files under the home
// folder this way (`~/.gemini/config/mcp_config.json`). `~user` and other
// variables are not read: their value on the member's side is not known here.
const HOME_PREFIX_RE = /^(?:~|\$HOME|\$\{HOME\})(?=$|\/)/;

/** A path that names its own place (absolute, a Windows drive, or under the home folder), so it is never taken relative to a folder. */
export function isAnchoredFilePath(filePath: string): boolean {
  return filePath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(filePath) || HOME_PREFIX_RE.test(filePath);
}

/** The path with its leading home folder replaced by `homeDir`; any other path as it is. */
export function expandHomeFolder(filePath: string, homeDir: string): string {
  const match = HOME_PREFIX_RE.exec(filePath);
  return match && homeDir ? homeDir + filePath.slice(match[0].length) : filePath;
}
