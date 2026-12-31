import { CaretDownIcon, type Icon as PhosphorIcon } from "@phosphor-icons/react";

import { ChatTime } from "./chat-time";

interface ChatCardRowProps {
  icon: PhosphorIcon;
  /** What the card is about. */
  preview: string;
  /** Who and when, how it ended. */
  outcome: string;
  /** The moment the outcome ends with. */
  at?: string;
  /** The end of it that a narrow line never cuts. */
  outcomeEnd?: string;
  open: boolean;
  onToggle: () => void;
}

/** A folded card's one line (a used approval, an answered choice, a
 *  scheduled task's post): its icon, what it is about, then who and when; a
 *  click opens the card under it and folds it again. */
export const ChatCardRow = ({ icon: Icon, preview, outcome, at, outcomeEnd, open, onToggle }: ChatCardRowProps): JSX.Element => (
  <button type="button" className="chat-card-row" aria-expanded={open} onClick={onToggle}>
    <Icon className="chat-card-row-icon" size={14} aria-hidden="true" />
    <span className="chat-card-row-preview">{preview}</span>
    <span className="chat-card-row-outcome">
      <span>{outcome}{at && <> <ChatTime at={at} /></>}</span>
      {outcomeEnd && <span className="chat-card-row-outcome-end">{outcomeEnd}</span>}
    </span>
    <CaretDownIcon className="chat-card-row-chevron" size={14} aria-hidden="true" />
  </button>
);
