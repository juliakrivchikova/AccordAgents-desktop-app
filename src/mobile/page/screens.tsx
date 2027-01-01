import { useEffect, useState, type ComponentType } from "react";
import { Bar } from "../app/bar";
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

/**
 * A screen the app starts without. Once `take` has brought it, it is drawn at
 * once; opened before that, `waiting` stands for it. One that did not come is
 * asked for again when it is drawn anew (Try again, app/stack.tsx).
 */
const later = <Props extends object>(waiting: JSX.Element, load: () => Promise<ComponentType<Props>>): { Screen: ComponentType<Props>; take: () => Promise<void> } => {
  let taken: ComponentType<Props> | undefined;
  const take = async (): Promise<void> => { taken ??= await load(); };
  const Screen = (props: Props): JSX.Element => {
    const [state, setState] = useState<{ failure?: unknown }>();
    useEffect(() => {
      if (!taken) void take().then(() => setState({}), (failure: unknown) => setState({ failure }));
    }, []);
    if (state?.failure) throw state.failure;
    const Taken = taken;
    return Taken ? <Taken {...props} /> : waiting;
  };
  return { Screen, take };
};

const Paper = later(<><Header title="Paper" /><Body><Loading label="Loading paper" /></Body></>, async () => (await import("../documents/document-screen")).DocumentScreen);
const Settings = later(<><Header title="Settings" /><Body><Loading label="Loading settings" /></Body><Bar current="settings" /></>, async () => (await import("../settings/settings-screen")).SettingsScreen);

/**
 * What the app starts without, taken in once it has: an app can stay open for
 * days, and the files of one that has been replaced are gone from the worker
 * and from the site.
 */
export const loadTheRest = (): void => {
  const failed = (error: unknown): void => console.warn("A screen the app starts without is loaded when it is opened.", error);
  // One tap from the first screen, and small.
  Settings.take().catch(failed);
  setTimeout(() => Paper.take().catch(failed), 2_000);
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
      return <NewChatScreen />;
    case "chat":
      return <ChatScreen chatId={place.chatId} messageId={place.messageId} compose={place.compose} />;
    case "thread":
      return <ThreadScreen chatId={place.chatId} rootId={place.rootId} messageId={place.messageId} />;
    case "session":
      return <SessionScreen chatId={place.chatId} memberId={place.memberId} messageId={place.messageId} />;
    case "document":
      return <Paper.Screen chatId={place.chatId} documentId={place.documentId} />;
    case "accord":
      return <AccordScreen chatId={place.chatId} launchId={place.launchId} />;
  }
};
