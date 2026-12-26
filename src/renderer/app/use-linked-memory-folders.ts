import { useEffect, useState } from "react";

import type { LinkedMemoryFolder } from "../../shared/cliMemory";
import { cleanIpcError } from "../lib/ipc-error";

/** How long what stands below the folders waits for them, so it does not jump
 *  down: past this a disk behind a link does not answer. */
const FOLDERS_WAIT_MS = 1_000;

export interface LinkedMemoryFolders {
  /** None until they were looked for once. */
  folders: LinkedMemoryFolder[] | undefined;
  /** Still looking for them, and not for long: what is below waits. */
  waiting: boolean;
  error: string | undefined;
  /** The switch the User just used, shown at once until it is saved. */
  saving: { link: string; allowed: boolean } | undefined;
  setAllowed: (folder: LinkedMemoryFolder, allowed: boolean) => Promise<void>;
}

/** Claude Code's memory folders on this computer that are links (Settings →
 *  Memory). `onAllowed`: a folder was allowed and its notes were looked for. */
export const useLinkedMemoryFolders = (onAllowed: () => void): LinkedMemoryFolders => {
  const [folders, setFolders] = useState<LinkedMemoryFolder[]>();
  const [waited, setWaited] = useState(false);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState<LinkedMemoryFolders["saving"]>();

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => setWaited(true), FOLDERS_WAIT_MS);
    void window.consensus.listLinkedMemoryFolders()
      .then((value) => { if (current) setFolders(value); })
      .catch((caught: unknown) => {
        if (!current) return;
        setFolders([]);
        setError(cleanIpcError(caught));
      });
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, []);

  const setAllowed = async (folder: LinkedMemoryFolder, allowed: boolean): Promise<void> => {
    setSaving({ link: folder.link, allowed });
    setError(undefined);
    try {
      setFolders(await window.consensus.setLinkedMemoryFolderAllowed({ link: folder.link, target: folder.target, allowed }));
      if (allowed) onAllowed();
    } catch (caught) {
      setError(cleanIpcError(caught));
      // It may lead elsewhere now: shown as it is, or as it was if that fails too.
      await window.consensus.listLinkedMemoryFolders().then(setFolders).catch(() => undefined);
    } finally {
      setSaving(undefined);
    }
  };

  return { folders, waiting: !folders && !waited, error, saving, setAllowed };
};
