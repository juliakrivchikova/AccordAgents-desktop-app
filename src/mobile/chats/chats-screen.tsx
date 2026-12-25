import { ChecksIcon, ClockCounterClockwiseIcon, FolderIcon, MagnifyingGlassIcon, PushPinIcon, type Icon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Bar } from "../app/bar";
import { useNav, usePhone } from "../app/nav";
import { Body, Header } from "../app/screen";
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { Disclosure } from "../kit/disclosure";
import { Logo, SignalMark } from "../kit/marks";
import { Empty } from "../kit/status";
import { AlertsRow } from "../settings/alerts-row";
import { filterChats, sectionsOf, type ChatFilter, type ChatSection, type ListedChat } from "../view/chats";
import { ChatActions, Conversation } from "./conversation";
import { Filters } from "./filters";
import { KeepPlace } from "./keep-place";
import { NoChats } from "./no-chats";
import { Priority } from "./priority";
import { useChats } from "./use-chats";

/** A server lists this many chats and, beyond them, only pins (MOBILE_CHAT_LIST_LIMIT). */
const LISTED_CHATS = 100;

const ICONS: Record<ChatSection["kind"], Icon> = { pinned: PushPinIcon, recents: ClockCounterClockwiseIcon, project: FolderIcon };

const NOTHING: Record<Exclude<ChatFilter, "all">, string> = { waiting: "Nothing needs your answer", running: "No one is working", unread: "All caught up" };

interface SectionProps {
  section: ChatSection;
  folded: boolean;
  onToggle: () => void;
  now: number;
}

const Section = ({ section: { kind, name, chats }, folded, onToggle, now }: SectionProps): JSX.Element => {
  const Mark = ICONS[kind];
  return (
    <Disclosure
      open={!folded}
      onToggle={onToggle}
      className="bg-ui-sidebar px-4"
      label={<>
        <Mark size={16} aria-hidden className="shrink-0" />
        <span dir="auto" className="min-w-0 flex-1 truncate">{name}</span>
        {folded && chats.some(({ unread }) => unread) && <SignalMark signal="unread" />}
        {folded && <span className="text-caption text-quiet tabular-nums">{chats.length}</span>}
      </>}
    >
      <div className="flex flex-col">{chats.map((one) => <Conversation key={one.chat.id} listed={one} now={now} />)}</div>
    </Disclosure>
  );
};

const Everything = ({ listed, now }: { listed: readonly ListedChat[]; now: number }): JSX.Element => {
  const { folds } = usePhone();
  const folded = useStore(folds.groups);
  return (
    <>
      <Priority listed={listed} now={now} />
      {sectionsOf(listed, folded).map((section) => (
        <Section key={section.key} section={section} folded={folded.includes(section.key)} onToggle={() => folds.toggleGroup(section.key)} now={now} />
      ))}
      {listed.length >= LISTED_CHATS && <p className="px-4 py-3 text-caption text-quiet">The {LISTED_CHATS} latest chats and all pins</p>}
    </>
  );
};

/** A place of its own in the list for every filter, found again when she comes back to it. */
const useFilter = () => {
  const [filter, setFilter] = useState<ChatFilter>("all");
  const scroller = useRef<HTMLDivElement>(null);
  const places = useRef<Partial<Record<ChatFilter, number>>>({});
  useLayoutEffect(() => { scroller.current!.scrollTop = places.current[filter] ?? 0; }, [filter]);
  const choose = (next: ChatFilter): void => {
    places.current[filter] = scroller.current!.scrollTop;
    setFilter(next);
  };
  return { filter, choose, scroller };
};

export const ChatsScreen = (): JSX.Element => {
  const nav = useNav();
  const { list, listed, now, failure, problem, isRefreshing, refresh } = useChats();
  const { filter, choose, scroller } = useFilter();
  const chats = filterChats(listed, filter);
  return (
    <>
      <Header
        start={<Logo />}
        title="Chats"
        refreshing={isRefreshing}
        failure={problem}
        tools={<IconButton icon={MagnifyingGlassIcon} label="Search chats" onClick={() => nav.go({ kind: "search" })} />}
      >
        {listed.length > 0 && <Filters listed={listed} current={filter} onChoose={choose} />}
      </Header>
      <KeepPlace scroller={scroller} of={filter}>
        <Body ref={scroller} onRefresh={refresh} refreshing={isRefreshing}>
          <AlertsRow />
          {listed.length === 0 ? <NoChats list={list} failure={failure} onRetry={refresh} />
            : filter === "all" ? <Everything listed={listed} now={now} />
            : chats.length > 0 ? chats.map((one) => <Conversation key={one.chat.id} listed={one} now={now} asking={filter === "waiting"} />)
            : <Empty icon={ChecksIcon} title={NOTHING[filter]} action={<Button onClick={() => choose("all")}>All chats</Button>} />}
        </Body>
      </KeepPlace>
      <Bar current="chats" />
      <ChatActions listed={listed} />
    </>
  );
};
