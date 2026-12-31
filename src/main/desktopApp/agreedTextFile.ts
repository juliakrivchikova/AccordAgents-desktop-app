import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { userDataPath } from "../platform";
import type { AgreedTextFile } from "../services/lockedTextGuard";
import type { Sealer } from "../services/serverCopies/settingsCopy";

const SEALED = "sealed:";

/** What the file holds; undefined when this app did not write it. Throws while
 *  the system's secret store does not answer: that says nothing of the file. */
export function openAgreedText(stored: string, sealer: Sealer): string | undefined {
  if (!stored.startsWith(SEALED)) return sealer.available() ? undefined : stored;
  if (!sealer.available()) throw new Error("The system's secret store is not available now.");
  try {
    return sealer.open(stored.slice(SEALED.length));
  } catch (error) {
    if (sealer.open(sealer.seal(SEALED)) !== SEALED) throw error;
    return undefined;
  }
}

/** The text the User locked, sealed by the system's secret store, so that a
 *  program that rewrites the databases cannot rewrite it here to match. A
 *  computer without such a store keeps it as it is: a change is still noticed. */
export function agreedTextFile(sealer: Sealer): AgreedTextFile {
  const file = path.join(userDataPath(), "locked-text");
  return {
    load: async () => {
      const stored = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        // Made unreadable, or something else in its place.
        if (["ENOENT", "EACCES", "EPERM", "EISDIR", "ELOOP"].includes(error.code ?? "")) return undefined;
        throw error;
      });
      return stored === undefined ? undefined : openAgreedText(stored, sealer);
    },
    save: async (text) => {
      const written = `${file}.new`;
      const sealed = sealer.available();
      // A store away for a while never costs the seal: the next save is tried again.
      if (!sealed && (await readFile(file, "utf8").catch(() => "")).startsWith(SEALED)) throw new Error("The system's secret store is not available now.");
      await writeFile(written, sealed ? `${SEALED}${sealer.seal(text)}` : text, { mode: 0o600 });
      await rename(written, file);
    }
  };
}
