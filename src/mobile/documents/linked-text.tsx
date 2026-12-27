import { artifactTextPieces } from "../../shared/artifacts";
import { useNav } from "../app/nav";

/** Plain words in which a reference to a document is its name, and opens it. */
export const LinkedText = ({ text, chatId }: { text: string; chatId: string }): JSX.Element => {
  const nav = useNav();
  return (
    <>
      {artifactTextPieces(text).map((piece, index) => "artifactId" in piece
        ? <button key={index} type="button" className="inline select-text text-start text-ui-link underline wrap-anywhere" onClick={() => nav.go({ kind: "document", chatId, documentId: piece.artifactId })}>{piece.label ?? "document"}</button>
        : piece.text)}
    </>
  );
};
