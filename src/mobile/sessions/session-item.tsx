import { CalendarBlankIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { sessionsDelegationSummary, SESSIONS_REPLIED_SUMMARY } from "../../shared/mainSessionView";
import { usePhone } from "../app/nav";
import { CardRow } from "../cards/card-row";
import { ChatRow } from "../chat/chat-row";
import { Message } from "../chat/message";
import { useStore } from "../data/store";
import { Disclosure } from "../kit/disclosure";
import { ProviderMark } from "../kit/marks";
import type { Chat } from "../protocol/chats";
import type { SessionItem, WorkRow } from "../view/session-items";
import { clockOf } from "../view/time";
import { TurnHead } from "./turn-head";
import { WorkRows } from "./work-rows";

/** Which folds stand open is kept above the rows: a turn is another row once it has ended, and one scrolled away comes back as she left it. */
const useFold = (id: string): { open: boolean; onToggle: () => void } => {
  const { folds } = usePhone();
  return { open: useStore(folds.opened, (opened) => opened[id] === true), onToggle: () => folds.toggle(id) };
};

const Tasks = ({ rows, chat }: { rows: readonly WorkRow[]; chat: Chat }): JSX.Element => <WorkRows label={sessionsDelegationSummary(rows.length)} rows={rows} chatId={chat.id} />;

const Replied = ({ row, chat }: { row: WorkRow; chat: Chat }): JSX.Element => <WorkRows label={SESSIONS_REPLIED_SUMMARY} rows={[row]} chatId={chat.id} />;

type ItemOf<K extends SessionItem["is"]> = Extract<SessionItem, { is: K }>;

const Turn = ({ item: { id, row, head, tasks, replied, by }, chat }: { item: ItemOf<"turn">; chat: Chat }): JSX.Element => {
  const fold = useFold(`${id} tasks`);
  const isFolded = tasks !== undefined && head?.is === "worked";
  return (
    <div className="flex flex-col gap-3">
      <Message
        row={row}
        chat={chat}
        head={(head || by) && (
          <>
            {by && <ProviderMark provider={by} size={16} />}
            {head && <TurnHead head={head} fold={isFolded ? fold : undefined} />}
          </>
        )}
        tasks={tasks && (!isFolded || fold.open) && <Tasks rows={tasks} chat={chat} />}
      />
      <CardRow row={row} chat={chat} />
      {replied && <Replied row={replied} chat={chat} />}
    </div>
  );
};

interface FoldedProps {
  item: ItemOf<"script" | "assignment">;
  chat: Chat;
  icon?: ReactNode;
  /** Whose it is, and when. */
  detail: string;
}

/** A message that is its first words until she opens it. */
const Folded = ({ item: { id, row, preview }, chat, icon, detail }: FoldedProps): JSX.Element => {
  const fold = useFold(id);
  const label = (
    <>
      {icon}
      <span className="min-w-0 flex-1">
        {!fold.open && <span dir="auto" className="block truncate">{preview}</span>}
        <span className="block truncate text-caption text-quiet">{detail}</span>
      </span>
    </>
  );
  return <Disclosure still label={label} {...fold}><Message row={row} chat={chat} /></Disclosure>;
};

/** One item of a chat with a main session or of a member's session. */
export const Item = ({ item, chat }: { item: SessionItem; chat: Chat }): JSX.Element => {
  switch (item.is) {
    case "turn":
      return <Turn item={item} chat={chat} />;
    case "tasks":
      return <Tasks rows={item.tasks} chat={chat} />;
    case "replied":
      return <><CardRow row={item.row} chat={chat} /><Replied row={item.replied} chat={chat} /></>;
    case "script":
      return <Folded item={item} chat={chat} icon={<CalendarBlankIcon size={16} aria-hidden className="shrink-0" />} detail={[item.name, clockOf(item.row.createdAt)].filter(Boolean).join(", ")} />;
    case "assignment":
      return <Folded item={item} chat={chat} detail={item.from ? `Task from ${item.from}` : "Task"} />;
    case "compaction":
      return <p className="text-caption text-quiet">{item.words}</p>;
    case "row":
      return <ChatRow row={item.row} chat={chat} />;
  }
};
