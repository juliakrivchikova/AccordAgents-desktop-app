import { FilesIcon } from "@phosphor-icons/react";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";

interface PaperChipProps {
  chatId: string;
  documentId: string;
  /** As her server names it. Without it, by the newest note of the chat. */
  name?: string;
  /** As it was written; none for a bare reference. */
  label?: string;
}

/** A paper's name that opens it, by the name it has now: the computer's chip (ArtifactLink), the same wherever it stands (the User, 2027-01-02). */
export const PaperChip = ({ chatId, documentId, name, label = "Paper" }: PaperChipProps): JSX.Element => {
  const nav = useNav();
  const noted = useStore(usePhone().documents, ({ names }) => names[documentId]);
  return (
    <button type="button" className="phone-way paper-chip select-text" onClick={() => nav.go({ kind: "document", chatId, documentId })}>
      <FilesIcon size="1em" aria-hidden />{name ?? noted ?? label}
    </button>
  );
};
