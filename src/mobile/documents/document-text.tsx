import { MessageText } from "../chat/message-text";

/** The text of a document. */
export const DocumentText = ({ text, chatId }: { text: string; chatId: string }): JSX.Element => (
  <div className="text-reading"><MessageText asWritten text={text} chatId={chatId} /></div>
);
