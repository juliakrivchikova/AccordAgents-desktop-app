import { UsersIcon } from "@phosphor-icons/react";
import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Dot } from "../kit/marks";
import type { Chat } from "../protocol/chats";
import { listedMembers, mainSessionOf, memberRowsOf, runningCount, sessionRowsOf } from "../view/members";
import { MembersSheet } from "./members-sheet";
import { SessionsSheet } from "./sessions-sheet";

/** The button at the end of a chat's header and the sheet of members it opens. */
export const MembersButton = ({ chat }: { chat: Chat }): JSX.Element => {
  const nav = useNav();
  const phone = usePhone();
  const open = { chat, rows: useStore(phone.rows), cards: useStore(phone.cards), entries: useStore(phone.queue.state, (state) => state.entries) };
  const isOpen = useStore(nav.where, ({ layers }) => layers.some((layer) => layer.name === "members"));
  const mainId = mainSessionOf(chat);
  const sessions = mainId ? sessionRowsOf(open, mainId, Date.now()) : undefined;
  const count = sessions ? runningCount(sessions) : listedMembers(chat).length;
  const accord = useStore(phone.documents, ({ pinned }) => sessions ? pinned : undefined);
  const label = sessions ? ["Sessions", count > 0 && `${count} running`, accord && "an Accord is open"].filter(Boolean).join(", ") : `Members, ${count}`;
  return (
    <>
      <Button variant="text" aria-label={label} aria-haspopup="dialog" aria-expanded={isOpen} className="min-w-11 shrink-0 gap-1 px-2" onClick={() => nav.show({ name: "members" })}>
        <span className="relative grid">
          <UsersIcon />
          {accord && <span className="absolute -end-0.5 -top-0.5 flex"><Dot tone="accent" /></span>}
        </span>
        {count > 0 && <span className={sessions ? "text-ui-link tabular-nums" : "tabular-nums"}>{count}</span>}
      </Button>
      <Layer name="members">
        {() => sessions ? <SessionsSheet chat={chat} rows={sessions} accord={accord} /> : <MembersSheet chat={chat} rows={memberRowsOf(open, Date.now())} />}
      </Layer>
    </>
  );
};
