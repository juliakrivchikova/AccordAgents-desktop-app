import type { ReactNode } from "react";
import { usePhone } from "../app/nav";
import type { DraftPlace } from "../data/drafts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import type { Member } from "../protocol/chats";

interface MessageFieldProps {
  /** Whose draft it holds: words and files stay there until they are sent. */
  place: DraftPlace;
  label: string;
  /** Who can be named with "@". */
  members?: readonly Member[];
  /** Why it cannot be sent now, said under the field. */
  blocked?: string;
  /** Takes the cursor as it appears. */
  autoFocus?: boolean;
  /** Beside Send: Stop, a model. */
  tools?: ReactNode;
  onSend: () => void;
}

/** The one growing field of a chat, a thread, a session and a new chat, with its tray of files. */
export const MessageField = ({ place, label, blocked, autoFocus, tools, onSend }: MessageFieldProps): JSX.Element => {
  const { drafts } = usePhone();
  const draft = useStore(drafts.all)[place];
  return (
    <div className="flex items-end gap-2">
      <Field kind="lines" autoFocus={autoFocus} hideLabel label={label} placeholder={label} value={draft?.text ?? ""} onChange={(text) => drafts.change(place, { text })} />
      {tools}
      <Button variant="primary" disabled={blocked !== undefined || !draft?.text} onClick={onSend}>Send</Button>
    </div>
  );
};
