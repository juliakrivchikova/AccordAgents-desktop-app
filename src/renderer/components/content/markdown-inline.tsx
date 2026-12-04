import { useChatSessionsLinks } from "../chat/chat-sessions-links";
import { renderInline } from "./markdown-text";

/** One line of markdown without blocks (a checklist item): links, code,
 *  bold and mentions as a message shows them. */
export const MarkdownInline = (props: { text: string }): JSX.Element => {
  const sessionsLinks = useChatSessionsLinks();
  return <>{renderInline(props.text, "inline", { sessionsLinks })}</>;
};
