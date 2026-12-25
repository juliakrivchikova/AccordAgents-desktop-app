import { LinkedText } from "./linked-text";

/** The text of a document as it was written, without members' chips. The shared Markdown drawing takes this one place. */
export const DocumentText = ({ text, chatId }: { text: string; chatId: string }): JSX.Element => (
  <div dir="auto" className="whitespace-pre-wrap text-reading wrap-anywhere"><LinkedText text={text} chatId={chatId} /></div>
);
