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
import { useFork, type ForkRun } from "./fork";
import { StopMember, WorkState } from "./work-state";

interface MembersSheetProps {
  chat: Chat;
  rows: readonly MemberRow[];
  run: ForkRun;
}

/** The members of a chat without a main session. */
export const MembersSheet = ({ chat, rows, run }: MembersSheetProps): JSX.Element => {
  const nav = useNav();
  const [forkOf, setForkOf] = useState<string>();
  // Of an older server only their handles: nothing to tell, and no id to fork by.
  const hasMembers = chat.members !== undefined;
  const open = ({ messageId, threadRootId }: NonNullable<MemberRow["opens"]>): void => {
    if (threadRootId) nav.go({ kind: "thread", chatId: chat.id, rootId: threadRootId, messageId });
    else nav.replace({ kind: "chat", chatId: chat.id, messageId });
  };
  return (
    <Sheet title={rows.length === 0 ? "Members" : rows.length === 1 ? "1 member" : `${rows.length} members`}>
      {rows.length === 0 ? <Empty icon={UsersIcon} title="No members in this chat yet" /> : (
        <Rows>
          {rows.map(({ member, status, state, stop, opens }) => (
            <div key={member.id}>
              <Row
                start={<Avatar chatId={chat.id} member={member} />}
                title={<span className="flex flex-wrap items-baseline gap-x-2">{member.displayName}{status !== "idle" && <WorkState status={status} state={state} />}</span>}
                note={hasMembers && memberDetail(member)}
                onClick={opens && (() => open(opens))}
                action={<span className="flex items-center">
                  {stop && <StopMember chatId={chat.id} memberId={member.id} name={member.displayName} stop={stop} />}
                  {hasMembers && (
                    <IconButton icon={GitForkIcon} label={`${FORK_TO_NEW_CHAT_LABEL}: ${member.displayName}`} aria-expanded={forkOf === member.id} disabled={run.starting}
                      onClick={() => setForkOf(forkOf === member.id ? undefined : member.id)} />
                  )}
                </span>}
              />
              {forkOf === member.id && <ForkPart chatId={chat.id} memberId={member.id} run={run} />}
            </div>
          ))}
        </Rows>
      )}
    </Sheet>
  );
};

const ForkPart = ({ chatId, memberId, run }: { chatId: string; memberId: string; run: ForkRun }): JSX.Element => {
  const { note, start, starting } = useFork(chatId, memberId, run);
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
