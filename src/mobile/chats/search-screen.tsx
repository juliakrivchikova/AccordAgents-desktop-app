import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { MOBILE_CHAT_LIST_LIMIT } from "../../shared/mobileChatRow";
import { useNav } from "../app/nav";
import { Body, useProblem } from "../app/screen";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Empty } from "../kit/status";
import { searchChats } from "../view/chats";
import { ChatActions, Conversation } from "./conversation";
import { KeepPlace } from "./keep-place";
import { NoChats } from "./no-chats";
import { useChats } from "./use-chats";

/** What she types narrows the chats this phone knows, project by project. Back from a chat finds it as she left it. */
export const SearchScreen = (): JSX.Element => {
  const nav = useNav();
  const { list, listed, now, failure, problem, isRefreshing, refresh } = useChats();
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const change = (next: string): void => {
    setQuery(next);
    scroller.current!.scrollTop = 0;
  };
  const trouble = useProblem(problem);
  const found = searchChats(listed, query);
  return (
    <>
      <header className="flex min-h-13 shrink-0 touch-none items-center gap-1 border-b border-ui-border bg-ui-bg py-1 ps-4 pe-2">
        <h1 className="sr-only">Search chats</h1>
        <div className="min-w-0 flex-1">
          <Field ref={field} kind="search" label="Search chats" hideLabel placeholder="Search chats" value={query} onChange={change} autoFocus onEnter={() => field.current?.blur()} />
        </div>
        <Button variant="text" className="shrink-0 text-ui-link" onClick={nav.back}>Cancel</Button>
      </header>
      <KeepPlace scroller={scroller} of={query}>
        <Body ref={scroller} onRefresh={refresh} refreshing={isRefreshing}>
          <div className={trouble ? "px-4 py-3" : "px-4 py-3 text-caption text-quiet compact:py-2"}>
            {trouble || (
              <>
                <span className="compact:hidden">Search includes titles, projects and previews from the {MOBILE_CHAT_LIST_LIMIT} latest chats and pins.</span>
                <span className="hidden compact:inline">{MOBILE_CHAT_LIST_LIMIT} latest chats and pins</span>
              </>
            )}
          </div>
          {listed.length === 0 ? <NoChats list={list} failure={failure} onRetry={refresh} />
            : found.length === 0 && <Empty icon={MagnifyingGlassIcon} title={`No matches for “${query.trim()}”`} note="Try a different title or project." />}
          {found.map(({ key, name, chats }) => (
            <section key={key}>
              <h2 dir="auto" className="truncate bg-ui-sidebar px-4 py-2 text-label text-ui-text-2">{name}</h2>
              <div className="flex flex-col">{chats.map((one) => <Conversation key={one.chat.id} listed={one} now={now} />)}</div>
            </section>
          ))}
        </Body>
      </KeepPlace>
      <ChatActions listed={listed} />
    </>
  );
};
