import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { userDataPath } from "../platform";
import type { AgreedTextFile } from "../services/lockedTextGuard";
import type { Sealer } from "../services/serverCopies/settingsCopy";

const SEALED = "sealed:";

/** The text the User locked, sealed by the system's secret store, so that a
 *  program that rewrites the databases cannot rewrite it here to match. A
 *  computer without such a store keeps it as it is: a change is still noticed. */
export function agreedTextFile(sealer: Sealer): AgreedTextFile {
  const file = path.join(userDataPath(), "locked-text");
  return {
    load: async () => {
      const stored = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      return stored?.startsWith(SEALED) ? sealer.open(stored.slice(SEALED.length)) : stored;
    },
    save: async (text) => {
      const written = `${file}.new`;
      await writeFile(written, sealer.available() ? `${SEALED}${sealer.seal(text)}` : text, { mode: 0o600 });
      await rename(written, file);
    }
  };
}
