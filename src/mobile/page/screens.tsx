import { lazy, Suspense } from "react";
import type { Place } from "../app/places";
import { Body, Header } from "../app/screen";
import { ChatScreen } from "../chat/chat-screen";
import { ThreadScreen } from "../chat/thread-screen";
import { ChatsScreen } from "../chats/chats-screen";
import { SearchScreen } from "../chats/search-screen";
import { AccordScreen } from "../documents/accord-screen";
import { Loading } from "../kit/status";
import { NewChatScreen } from "../new-chat/new-chat-screen";
import { SessionScreen } from "../sessions/session-screen";
import { SettingsScreen } from "../settings/settings-screen";

const loadDocuments = () => import("../documents/document-screen");
const DocumentScreen = lazy(async () => ({ default: (await loadDocuments()).DocumentScreen }));

/**
 * What the app starts without, taken in once it has: an app can stay open for
 * days, and the files of one that has been replaced are gone from the worker
 * and from the site.
 */
export const loadTheRest = (): void => {
  setTimeout(() => loadDocuments().catch((error: unknown) => console.warn("The screen of a document is loaded when it is opened.", error)), 2_000);
};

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
      return (
        <Suspense fallback={<><Header title="Document" /><Body><Loading label="Loading document" /></Body></>}>
          <DocumentScreen chatId={place.chatId} documentId={place.documentId} />
        </Suspense>
      );
    case "accord":
      return <AccordScreen chatId={place.chatId} launchId={place.launchId} />;
  }
};
