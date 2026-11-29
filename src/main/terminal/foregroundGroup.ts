import { execFile } from "node:child_process";

/**
 * The foreground process group of the terminal a shell controls, read with
 * ps. It equals the shell's pid while the shell waits at its prompt, and is a
 * command's group while one runs. The process name cannot tell these apart:
 * macOS /bin/sh is bash and reports itself as "bash". Undefined when ps
 * cannot say.
 */
export function readForegroundGroup(shellPid: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "tpgid=", "-p", String(shellPid)], { timeout: 1_000 }, (error, stdout) => {
      const group = Number.parseInt(String(stdout).trim(), 10);
      resolve(error || !Number.isFinite(group) || group <= 0 ? undefined : group);
    });
  });
}

/**
 * Windows has no terminal process groups: a command runs in the terminal
 * while its shell has a child process. Answers the way readForegroundGroup
 * does: the shell's own pid while it waits at its prompt, a child's pid while
 * a command runs. When Windows cannot say, 0 (not the shell): a quit then
 * asks rather than stops a command unasked.
 */
export function readWindowsForegroundChild(shellPid: number): Promise<number> {
  const query = `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${shellPid}" | `
    + "Where-Object { $_.Name -notin 'conhost.exe','OpenConsole.exe' } | Select-Object -First 1).ProcessId";
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], { timeout: 1_400, windowsHide: true }, (error, stdout) => {
      const child = Number.parseInt(String(stdout).trim(), 10);
      resolve(error ? 0 : Number.isFinite(child) && child > 0 ? child : shellPid);
    });
  });
}
