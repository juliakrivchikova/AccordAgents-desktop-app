import { useEffect, useRef } from "react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type { OpenPaper } from "./use-open-paper";

/** A new name for an open paper, in the place of what stands there while none is asked for. */
export const RenameRow = ({ paper: { renameValue, setRenameValue, setRenaming, submitRename, busy } }: { paper: OpenPaper }): JSX.Element => {
  useLocale();
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The menu it was chosen in lets the focus go once it is closed.
    const closed = setTimeout(() => {
      name.current?.focus();
      name.current?.select();
    });
    return () => clearTimeout(closed);
  }, []);
  return (
    <div className="artifact-rename-row">
      <input ref={name} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} aria-label={t("New paper name")} />
      <button type="button" className="artifact-primary-action" disabled={busy || !renameValue.trim()} onClick={submitRename}>{t("Save")}</button>
      <button type="button" className="artifact-secondary-action" onClick={() => setRenaming(false)}>{t("Cancel")}</button>
    </div>
  );
};
