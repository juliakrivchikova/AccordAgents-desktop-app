import { UsersIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { AccordMergeIcon } from "@/renderer/components/chat/accord-merge-icon";
import { accordProgressStatus } from "../../shared/accordProgress";
import { useNav, usePhone } from "../app/nav";
import type { Place } from "../app/places";
import { ReadState } from "../app/read-state";
import { useNames } from "../app/use-names";
import { IDLE } from "../data/load";
import { useStore } from "../data/store";
import { Disclosure } from "../kit/disclosure";
import { ProviderMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import { Empty } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { placesOf, type SessionRow } from "../view/members";
import { wordsIn } from "../view/names";
import { isChatRead } from "../view/rows";
import { accordsListed } from "../view/sessions";
import { StopMember, WorkState } from "./work-state";

interface SessionsProps {
  chat: Chat;
  rows: readonly SessionRow[];
}

const FOLDS = [["previous", "Previous agents"], ["removed", "Removed"]] as const;

/** What works beside the main session. Before the chat's messages are here nobody knows what an agent does, nor its task. */
export const SessionsSheet = ({ chat, rows }: SessionsProps): JSX.Element => {
  const { data, queue } = usePhone();
  const entries = useStore(queue.state, (state) => state.entries);
  const opened = useStore(data.opened, (chats) => chats[chat.id]);
  return (
    <Sheet title="Sessions">
      {isChatRead(chat.id, opened?.page, entries) ? <Sessions chat={chat} rows={rows} />
        : <ReadState loading="Loading the sessions" failed="The sessions did not load" load={opened?.newest ?? IDLE} onRetry={() => data.readNewest(chat.id)} />}
    </Sheet>
  );
};

/** The Accords, then the agents. */
const Sessions = ({ chat, rows }: SessionsProps): JSX.Element => {
  const nav = useNav();
  const names = useNames();
  const { folds, sessions, documents } = usePhone();
  const known = useStore(sessions);
  const written = useStore(documents);
  const accords = known?.chat.id === chat.id ? accordsListed(known, written) : [];
  const unfolded = useStore(folds.opened);
  const [held, setHeld] = useState(() => placesOf([], rows));
  const places = placesOf(held, rows);
  if (places !== held) setHeld(places);
  // From one session to another, Back still leads to the chat.
  const open = (place: Place): void => nav.where.get().places.at(-1)?.kind === "session" ? nav.replace(place) : nav.go(place);
  const rowsIn = (group: SessionRow["group"]): SessionRow[] => places.filter((place) => place.group === group).flatMap(({ id }) => rows.find((row) => row.id === id) ?? []);
  const list = (label: string, shown: readonly SessionRow[]): JSX.Element => (
    <Rows label={label} isList>
      {shown.map(({ id, title, provider, status, state, time, stop }) => (
        <div key={id} role="listitem">
          <Row
            start={provider && <ProviderMark provider={provider} size={16} />}
            title={<span dir="auto">{title}</span>}
            note={<WorkState status={status} state={state} time={time} />}
            onClick={() => open({ kind: "session", chatId: chat.id, memberId: id })}
            action={stop && <StopMember chatId={chat.id} memberId={id} name={title} stop={stop} />}
          />
        </div>
      ))}
    </Rows>
  );
  if (rows.length === 0 && accords.length === 0) return <Empty icon={UsersIcon} title="No sessions yet" />;
  const current = rowsIn("current");
  return (
    <div className="flex flex-col gap-3">
      {accords.length > 0 && (
        <Rows>
          {accords.map(({ launchId, progress }) => (
            <Row key={launchId} start={<AccordMergeIcon className="size-5" />} caption="Accord" title={<span className="line-clamp-2">{progress.title}</span>} note={wordsIn(names, accordProgressStatus(progress))} onClick={() => open({ kind: "accord", chatId: chat.id, launchId })} />
          ))}
        </Rows>
      )}
      {current.length > 0 && list("Agents", current)}
      {FOLDS.map(([group, label]) => ({ group, label, shown: rowsIn(group), fold: `sessions ${chat.id} ${group}` })).filter(({ shown }) => shown.length > 0).map(({ group, label, shown, fold }) => (
        <div key={group}>
          <Disclosure label={<>{label}<span className="text-quiet tabular-nums">{shown.length}</span></>} open={unfolded[fold] === true} onToggle={() => folds.toggle(fold)}>
            {list(label, shown)}
          </Disclosure>
        </div>
      ))}
    </div>
  );
};
