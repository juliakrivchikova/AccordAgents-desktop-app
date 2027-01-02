import type { ReactNode } from "react";
import { MarkdownPieces, type MarkdownPiece } from "@/components/content/markdown";
import { linkedTextPieces } from "../../shared/markdownInline";
import { WebLink } from "../chat/message-text";
import { PaperChip } from "./paper-chip";

/** Plain words in which a document is its name and opens it, and a web address is a link as in a message. `asWritten`: only the addresses, so nothing is hidden behind a name. */
export const LinkedText = ({ text, chatId, asWritten }: { text: string; chatId: string; asWritten?: boolean }): JSX.Element => (
  <MarkdownPieces pieces={linkedTextPieces(text, { asWritten })} parts={{ piece: (piece) => drawn(piece, chatId) }} />
);

const drawn = (piece: MarkdownPiece, chatId: string): ReactNode => {
  switch (piece.type) {
    case "artifactLink":
      return <PaperChip chatId={chatId} documentId={piece.artifactId} label={piece.label} />;
    case "externalLink":
      return <WebLink url={piece.url} label={piece.label} />;
    // linkedTextPieces reads nothing else.
    default:
      return undefined;
  }
};
