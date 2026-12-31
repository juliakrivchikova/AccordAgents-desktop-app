import { Fragment, type ReactNode } from "react";
import { linkedTextPieces, type LinkedTextPiece } from "../../shared/markdownInline";
import { useNav } from "../app/nav";
import { WebLink } from "../chat/message-text";

/** Plain words in which a document is its name and opens it, and a web address is a link as in a message. `asWritten`: only the addresses, so nothing is hidden behind a name. */
export const LinkedText = ({ text, chatId, asWritten }: { text: string; chatId: string; asWritten?: boolean }): JSX.Element => {
  const nav = useNav();
  const drawn = (piece: LinkedTextPiece): ReactNode => {
    switch (piece.type) {
      case "text":
        return piece.text;
      case "artifactLink":
        return <button type="button" className="inline select-text text-start text-ui-link underline wrap-anywhere" onClick={() => nav.go({ kind: "document", chatId, documentId: piece.artifactId })}>{piece.label ?? "paper"}</button>;
      case "externalLink":
        return <WebLink url={piece.url} label={piece.label} />;
    }
  };
  return <>{linkedTextPieces(text, { asWritten }).map((piece, index) => <Fragment key={index}>{drawn(piece)}</Fragment>)}</>;
};
