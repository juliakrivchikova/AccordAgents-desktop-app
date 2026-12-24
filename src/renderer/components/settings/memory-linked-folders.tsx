import { Fragment } from "react";

import { Switch } from "@/components/ui/switch";
import type { LinkedMemoryFolder } from "../../../shared/cliMemory";
import { memoryProjectName } from "../../../shared/memory";
import type { LinkedMemoryFolders } from "../../app/use-linked-memory-folders";
import { unmatchedFolderLabel } from "./memory-settings-item";

interface MemoryLinkedFoldersProps {
  linked: LinkedMemoryFolders;
}

function linkedFolderName({ projectPath, folder }: LinkedMemoryFolder): string {
  return projectPath ? memoryProjectName(projectPath) : unmatchedFolderLabel(folder);
}

/** Claude Code's memory folders that are links: an agent could point one at
 *  files it may not read, so each is read only once the User allows it here. */
export const MemoryLinkedFolders = ({ linked: { folders = [], error, saving, setAllowed } }: MemoryLinkedFoldersProps) => {
  if (folders.length === 0) return error ? <div className="inline-error memory-settings-error" role="alert">{error}</div> : null;
  return (
    <section className="gen-section" data-testid="memory-linked-folders">
      <h2 className="gen-section-title">Linked memory folders</h2>
      <p className="gen-section-desc">
        Claude Code keeps this memory in a linked folder. Members get its notes only when you allow it. Turning it off keeps the notes they already have.
      </p>
      <div className="gen-card">
        {folders.map((folder, index) => (
          <Fragment key={folder.link}>
            {index > 0 && <div className="gen-card-divider" />}
            <div className="gen-row" data-testid="memory-linked-folder">
              <div className="gen-row-text">
                <div className="gen-row-title">{linkedFolderName(folder)}</div>
                {/* In full: this is what she allows. */}
                <div className="gen-row-desc wrap-anywhere">{folder.target}</div>
              </div>
              <Switch
                aria-label={`Allow members to get the linked memory of ${linkedFolderName(folder)}`}
                checked={saving?.link === folder.link ? saving.allowed : folder.allowed}
                disabled={saving !== undefined}
                onChange={(event) => void setAllowed(folder, event.target.checked)}
              />
            </div>
          </Fragment>
        ))}
      </div>
      {error && <div className="inline-error" role="alert">{error}</div>}
    </section>
  );
};
