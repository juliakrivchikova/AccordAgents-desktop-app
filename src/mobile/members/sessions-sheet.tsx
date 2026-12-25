import { ChecksIcon, UsersIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { accordProgressStatus } from "../../shared/accordProgress";
import { useNav } from "../app/nav";
import type { Place } from "../app/places";
import { useNames } from "../app/use-names";
import { Disclosure } from "../kit/disclosure";
import { ProviderMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import { Empty } from "../kit/status";
import type { Chat } from "../protocol/chats";
import type { Accord } from "../view/documents";
import { inPlace, type SessionRow } from "../view/members";
import { wordsIn } from "../view/names";
import { StopMember, WorkState, WorkTime } from "./work-state";

interface SessionsSheetProps {
  chat: Chat;
  rows: readonly SessionRow[];
  accord?: Accord;
}

const FOLDS = [["previous", "Previous agents"], ["removed", "Removed"]] as const;

/** What works beside the main session: the open Accord, then the agents. */
export const SessionsSheet = ({ chat, rows, accord }: SessionsSheetProps): JSX.Element => {
  const nav = useNav();
  const names = useNames();
  const [opened] = useState(rows);
  const [unfolded, setUnfolded] = useState<ReadonlyArray<SessionRow["group"]>>([]);
  const shown = inPlace(opened, rows);
  // From one session to another, Back still leads to the chat.
  const open = (place: Place): void => nav.where.get().places.at(-1)?.kind === "session" ? nav.replace(place) : nav.go(place);
  const list = (group: SessionRow["group"]): JSX.Element => (
    <Rows>
      {shown.filter((row) => row.group === group).map(({ id, title, provider, status, state, time, stop }) => (
        <Row
          key={id}
          start={provider && <ProviderMark provider={provider} size={16} />}
          title={title}
          note={<WorkState status={status} state={state} />}
          value={time && <WorkTime time={time} />}
          onClick={() => open({ kind: "session", chatId: chat.id, memberId: id })}
          action={stop && <StopMember chatId={chat.id} memberId={id} name={title} stop={stop} />}
        />
      ))}
    </Rows>
  );
  const countOf = (group: SessionRow["group"]): number => shown.filter((row) => row.group === group).length;
  return (
    <Sheet title="Sessions">
      {rows.length === 0 && !accord ? <Empty icon={UsersIcon} title="No sessions yet" /> : (
        <div className="flex flex-col gap-3">
          {accord && (
            <Rows>
              <Row start={<ChecksIcon size={20} aria-hidden />} caption="Accord" title={accord.progress.title} note={wordsIn(names, accordProgressStatus(accord.progress))} onClick={() => open({ kind: "accord", chatId: chat.id, launchId: accord.launchId })} />
            </Rows>
          )}
          {countOf("current") > 0 && list("current")}
          {FOLDS.filter(([group]) => countOf(group) > 0).map(([group, label]) => (
            <div key={group}>
              <Disclosure label={<>{label}<span className="text-quiet tabular-nums">{countOf(group)}</span></>} open={unfolded.includes(group)}
                onToggle={() => setUnfolded(unfolded.includes(group) ? unfolded.filter((other) => other !== group) : [...unfolded, group])}>
                {list(group)}
              </Disclosure>
            </div>
          ))}
        </div>
      )}
    </Sheet>
  );
};
