import { MessageText } from "../chat/message-text";
import { drawDecision } from "./decision-card";

/** The text of a document, its questions to her as cards. */
export const DocumentText = ({ text, chatId }: { text: string; chatId: string }): JSX.Element => (
  <div className="text-reading"><MessageText asWritten text={text} chatId={chatId} card={drawDecision} /></div>
);
