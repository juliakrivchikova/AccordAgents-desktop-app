import { Bar } from "../app/bar";
import { later } from "../app/later";
import type { Place } from "../app/places";
import { Body, Header } from "../app/screen";
import { ChatScreen } from "../chat/chat-screen";
import { ThreadScreen } from "../chat/thread-screen";
import { ChatsScreen } from "../chats/chats-screen";
import { SearchScreen } from "../chats/search-screen";
import { Loading } from "../kit/status";
import { SessionScreen } from "../sessions/session-screen";

const Paper = later(<><Header title="Paper" /><Body><Loading label="Loading paper" /></Body></>, async () => (await import("../documents/papers")).DocumentScreen);
const Accord = later(<><Header title="Accord" /><Body><Loading label="Loading Accord" /></Body></>, async () => (await import("../documents/papers")).AccordScreen);
const NewChat = later(<><Header title="New chat" /><Body><Loading label="Loading" /></Body></>, async () => (await import("../new-chat/new-chat-screen")).NewChatScreen);
const Settings = later(<><Header title="Settings" /><Body><Loading label="Loading settings" /></Body><Bar current="settings" /></>, async () => (await import("../settings/settings-screen")).SettingsScreen);

/**
 * What the app starts without, taken in once it has: an app can stay open for
 * days, and the files of one that has been replaced are gone from the worker
 * and from the site.
 */
export const loadTheRest = (): void => {
  const failed = (error: unknown): void => console.warn("A screen the app starts without is loaded when it is opened.", error);
  // One tap from the first screen, and small.
  Promise.all([NewChat.take(), Settings.take()]).catch(failed);
  setTimeout(() => Promise.all([Paper.take(), Accord.take()]).catch(failed), 2_000);
};

/** The screen of every place. */
export const screenOf = (place: Place): JSX.Element => {
  switch (place.kind) {
    case "chats":
      return <ChatsScreen />;
    case "search":
      return <SearchScreen />;
    case "settings":
      return <Settings.Screen />;
    case "new-chat":
      return <NewChat.Screen />;
    case "chat":
      return <ChatScreen chatId={place.chatId} messageId={place.messageId} compose={place.compose} />;
    case "thread":
      return <ThreadScreen chatId={place.chatId} rootId={place.rootId} messageId={place.messageId} />;
    case "session":
      return <SessionScreen chatId={place.chatId} memberId={place.memberId} messageId={place.messageId} />;
    case "document":
      return <Paper.Screen chatId={place.chatId} documentId={place.documentId} />;
    case "accord":
      return <Accord.Screen chatId={place.chatId} launchId={place.launchId} />;
  }
};
