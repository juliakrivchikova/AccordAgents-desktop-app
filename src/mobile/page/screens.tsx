import type { Place } from "../app/places";
import { ChatScreen } from "../chat/chat-screen";
import { ThreadScreen } from "../chat/thread-screen";
import { ChatsScreen } from "../chats/chats-screen";
import { SearchScreen } from "../chats/search-screen";
import { AccordScreen } from "../documents/accord-screen";
import { DocumentScreen } from "../documents/document-screen";
import { NewChatScreen } from "../new-chat/new-chat-screen";
import { PairingScreen } from "../pairing/pairing-screen";
import { SessionScreen } from "../sessions/session-screen";
import { SettingsScreen } from "../settings/settings-screen";

/** The screen of every place. */
export const screenOf = (place: Place): JSX.Element => {
  switch (place.kind) {
    case "chats":
      return <ChatsScreen />;
    case "search":
      return <SearchScreen />;
    case "settings":
      return <SettingsScreen />;
    case "new-chat":
      return <NewChatScreen />;
    case "chat":
      return <ChatScreen chatId={place.chatId} messageId={place.messageId} compose={place.compose} />;
    case "thread":
      return <ThreadScreen chatId={place.chatId} rootId={place.rootId} messageId={place.messageId} />;
    case "session":
      return <SessionScreen chatId={place.chatId} memberId={place.memberId} messageId={place.messageId} />;
    case "document":
      return <DocumentScreen chatId={place.chatId} documentId={place.documentId} />;
    case "accord":
      return <AccordScreen chatId={place.chatId} />;
    case "pairing":
      return <PairingScreen />;
  }
};
