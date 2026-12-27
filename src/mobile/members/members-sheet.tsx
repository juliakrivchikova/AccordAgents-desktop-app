import { GitForkIcon, UsersIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { FORK_TO_NEW_CHAT_LABEL } from "../../shared/forkToNewChat";
import { useNav } from "../app/nav";
import { Button, IconButton } from "../kit/button";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import { Empty } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { memberDetail, type MemberRow } from "../view/members";
import { Avatar } from "./avatar";
import { useFork } from "./fork";
import { StopMember, WorkState } from "./work-state";

/** The members of a chat without a main session. */
export const MembersSheet = ({ chat, rows }: { chat: Chat; rows: readonly MemberRow[] }): JSX.Element => {
  const nav = useNav();
  const [forkOf, setForkOf] = useState<string>();
  const open = ({ messageId, threadRootId }: NonNullable<MemberRow["opens"]>): void => {
    const isInThread = nav.where.get().places.at(-1)?.kind === "thread";
    const place = { chatId: chat.id, messageId };
    // From a thread too, Back leads to the chat, and from the chat out of it.
    if (threadRootId) (isInThread ? nav.replace : nav.go)({ kind: "thread", rootId: threadRootId, ...place });
    else if (isInThread) nav.open([{ kind: "chat", ...place }]);
    else nav.replace({ kind: "chat", ...place });
  };
  return (
    <Sheet title={rows.length === 0 ? "Members" : rows.length === 1 ? "1 member" : `${rows.length} members`}>
      {rows.length === 0 ? <Empty icon={UsersIcon} title="No members in this chat yet" /> : (
        <Rows label="Members" isList>
          {rows.map(({ member, status, state, stop, opens }) => (
            <div key={member.id} role="listitem">
              <Row
                start={<Avatar chatId={chat.id} member={member} />}
                title={<span className="flex flex-wrap items-baseline gap-x-2"><span className="min-w-0 wrap-anywhere">{member.displayName}</span>{status !== "idle" && <WorkState status={status} state={state} />}</span>}
                note={memberDetail(member)}
                onClick={opens && (() => open(opens))}
                action={<span className="flex items-center">
                  {stop && <StopMember chatId={chat.id} memberId={member.id} name={member.displayName} stop={stop} />}
                  {member.kind && (
                    <IconButton icon={GitForkIcon} label={`${FORK_TO_NEW_CHAT_LABEL}: ${member.displayName}`} aria-expanded={forkOf === member.id}
                      onClick={() => setForkOf(forkOf === member.id ? undefined : member.id)} />
                  )}
                </span>}
              />
              {forkOf === member.id && <ForkPart chatId={chat.id} memberId={member.id} />}
            </div>
          ))}
        </Rows>
      )}
    </Sheet>
  );
};

const ForkPart = ({ chatId, memberId }: { chatId: string; memberId: string }): JSX.Element => {
  const { note, start, starting } = useFork(chatId, memberId);
  const part = useRef<HTMLDivElement>(null);
  // Of the last member it opens below the edge.
  useEffect(() => {
    part.current?.scrollIntoView({ block: "nearest" });
  }, [note]);
  return (
    <div ref={part} className="flex flex-col gap-2 px-3 pb-3">
      <Button className="w-full" busy={starting} disabled={!start} onClick={start}>{FORK_TO_NEW_CHAT_LABEL}</Button>
      <p role="status" className="text-note text-ui-text-2">{note}</p>
    </div>
  );
};
