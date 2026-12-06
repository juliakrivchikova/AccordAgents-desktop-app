import { useState } from "react";

import { Switch } from "@/components/ui/switch";
import type { MemoryNote } from "../../../shared/memory";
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
    <div className="memory-note-full">
      <div className="memory-note-full-row">
        <div className="memory-note-full-text">
          <div className="memory-note-full-title">Load in full</div>
          <div className="memory-note-full-desc">
            Every session gets the whole note with its instructions, not only its title in the list. Notes loaded in full share 8 KB.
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
      {error && <div className="inline-error memory-note-full-error">{error}</div>}
    </div>
  );
};
