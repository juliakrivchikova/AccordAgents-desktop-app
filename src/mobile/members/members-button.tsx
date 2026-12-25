import { UsersIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Dot } from "../kit/marks";
import type { Chat } from "../protocol/chats";
import { membersOf, runningCount } from "../view/members";
import { MembersSheet } from "./members-sheet";
import { SessionsSheet } from "./sessions-sheet";

/** The button at the end of a chat's header and the sheet of members it opens. */
export const MembersButton = ({ chat }: { chat: Chat }): JSX.Element => {
  const nav = useNav();
  const { rows: shown, data, documents, queue } = usePhone();
  const rows = useStore(shown);
  const page = useStore(data.opened, (opened) => opened[chat.id]?.page);
  const entries = useStore(queue.state, (state) => state.entries);
  const members = membersOf({ chat, rows, page, entries }, Date.now());
  const isOpen = useStore(nav.where, ({ layers }) => layers.some((layer) => layer.name === "members"));
  const [starting, setStarting] = useState(false);
  const isSessions = members.kind === "sessions";
  const count = isSessions ? runningCount(members.rows) : members.rows.length;
  const accord = useStore(documents, ({ pinned }) => isSessions ? pinned : undefined);
  const label = isSessions ? ["Sessions", count > 0 && `${count} running`, accord && "an Accord is open"].filter(Boolean).join(", ") : `Members, ${count}`;
  return (
    <>
      <Button variant="text" aria-label={label} aria-haspopup="dialog" aria-expanded={isOpen} className="min-w-11 shrink-0 gap-1 px-2" onClick={() => nav.show({ name: "members" })}>
        <span className="relative grid">
          <UsersIcon />
          {accord && <span className="absolute -end-0.5 -top-0.5 flex"><Dot tone="accent" /></span>}
        </span>
        {count > 0 && <span className={isSessions ? "text-ui-link tabular-nums" : "tabular-nums"}>{count}</span>}
      </Button>
      <Layer name="members">
        {() => isSessions
          ? <SessionsSheet chat={chat} rows={members.rows} accord={accord} />
          : <MembersSheet chat={chat} rows={members.rows} run={{ starting, setStarting }} />}
      </Layer>
    </>
  );
};
