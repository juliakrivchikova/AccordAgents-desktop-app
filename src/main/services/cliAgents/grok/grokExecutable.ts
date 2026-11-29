import { homedir } from "node:os";
import path from "node:path";

/**
 * The environment `grok` is looked up in: PATH, then `~/.grok/bin`, where
 * Grok's own installer (x.ai/cli/install.sh) puts it. The installer adds that
 * folder only to the shell's startup files, which a cloud machine's program
 * (and an app started outside a login shell) does not read; on a cloud
 * machine the app installs grok that way into the machine profile's home.
 */
export function grokCommandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = env.HOME?.trim() || homedir();
  const installed = path.join(home, ".grok", "bin");
  const parts = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return parts.includes(installed) ? env : { ...env, PATH: [...parts, installed].join(path.delimiter) };
}
