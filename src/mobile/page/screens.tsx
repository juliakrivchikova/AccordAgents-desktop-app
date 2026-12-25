import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Bar } from "../app/bar";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import type { Place } from "../app/places";
import { Body, Header } from "../app/screen";
import { Button, IconButton } from "../kit/button";
import { Logo } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";

// Each of these is only a frame until its area is written: it moves to that
// area's folder, and here stays the line that names it.

const Chats = (): JSX.Element => {
  const nav = useNav();
  return (
    <>
      <Header title={<span className="flex items-center gap-2"><Logo />Chats</span>} tools={<IconButton icon={MagnifyingGlassIcon} label="Search" onClick={() => nav.go({ kind: "search" })} />} />
      <Body><div className="p-4"><Rows><Row title="A chat" onClick={() => nav.go({ kind: "chat", chatId: "example" })} /></Rows></div></Body>
      <Bar current="chats" />
    </>
  );
};

const Settings = (): JSX.Element => {
  const nav = useNav();
  return (
    <>
      <Header title="Settings" />
      <Body><div className="p-4"><Rows><Row title="Send log" onClick={() => nav.show({ name: "send-log" })} /></Rows></div></Body>
      <Bar current="settings" />
      <Layer name="send-log">{() => <Sheet title="Send log" footer={<Button variant="primary" onClick={nav.close}>Done</Button>}>{null}</Sheet>}</Layer>
    </>
  );
};

const Chat = ({ chatId }: { chatId: string }): JSX.Element => {
  const nav = useNav();
  return (
    <>
      <Header title="Chat" detail={chatId} tools={<Button variant="text" onClick={() => nav.show({ name: "members" })}>Members</Button>} />
      <Body>{null}</Body>
      <Layer name="members">{() => <Sheet title="Members">{null}</Sheet>}</Layer>
    </>
  );
};

const Frame = ({ title }: { title: string }): JSX.Element => <><Header title={title} /><Body>{null}</Body></>;

/** The screen of every place. */
export const screenOf = (place: Place): JSX.Element => {
  switch (place.kind) {
    case "chats":
      return <Chats />;
    case "settings":
      return <Settings />;
    case "chat":
      return <Chat chatId={place.chatId} />;
    case "new-chat":
      return <Frame title="New chat" />;
    case "search":
      return <Frame title="Search" />;
    case "thread":
      return <Frame title="Thread" />;
    case "session":
      return <Frame title="Session" />;
    case "document":
      return <Frame title="Document" />;
    case "accord":
      return <Frame title="Accord" />;
    case "pairing":
      return <Frame title="Pair this phone" />;
  }
};
