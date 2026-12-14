import { useState } from "react";

import { Switch } from "@/components/ui/switch";
import { MEMORY_FULL_NOTES_KB, type MemoryNote } from "../../../shared/memory";
import { errorText } from "../review/review-conversation-data";

interface MemoryFullContentRowProps {
  /** The note as read just now; the switch waits for it. */
  note: MemoryNote | undefined;
  onChanged: (note: MemoryNote) => void;
}

/** The User's switch for a note every session gets whole with its
 *  instructions (loadFullContent): members mark such notes themselves, she
 *  sees and changes it here (2026-12-06). */
export const MemoryFullContentRow = ({ note, onChanged }: MemoryFullContentRowProps) => {
  // What she switched to, shown at once until the server answers.
  const [saving, setSaving] = useState<boolean | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function change(loadFullContent: boolean): Promise<void> {
    if (!note) return;
    setSaving(loadFullContent);
    setError(undefined);
    try {
      const result = await window.consensus.setMemoryNoteFullContent({ noteId: note.id, loadFullContent });
      if (result.ok) onChanged(result.value);
      else setError(result.error.message);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setSaving(undefined);
    }
  }

  return (
    <div className="mt-3.5">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-ui-13 font-medium text-ui-text">Load in full</div>
          <div className="mt-0.5 text-ui-12 text-ui-text-3">
            Every session gets the whole note with its instructions, not only its title in the list. Notes loaded in full share {MEMORY_FULL_NOTES_KB} KB.
          </div>
        </div>
        <Switch
          data-testid="memory-note-full-content"
          aria-label="Load this note in full in every session"
          checked={saving ?? note?.loadFullContent === true}
          disabled={!note || saving !== undefined || Boolean(note.archivedAt)}
          onChange={(event) => void change(event.target.checked)}
        />
      </div>
      {error && <div className="inline-error mt-2">{error}</div>}
    </div>
  );
};
