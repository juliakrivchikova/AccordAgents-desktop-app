import { CheckIcon, ProhibitIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { SESSIONS_WORK_STATUS_LABELS } from "../../shared/mainSessionView";
import { useNav } from "../app/nav";
import { Elapsed } from "../chat/message-head";
import { Button } from "../kit/button";
import { Dot, ProviderMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import type { WorkRow } from "../view/session-items";
import { lengthOf } from "../view/time";
import { useStop } from "./use-stop";

const StatusMark = ({ status }: Pick<WorkRow, "status">): JSX.Element => {
  const label = SESSIONS_WORK_STATUS_LABELS[status];
  switch (status) {
    case "running":
      return <Spinner size={14} label={label} className="text-ui-link" />;
    case "waiting":
      return <Dot tone="warning" label={label} />;
    case "done":
      return <CheckIcon size={16} role="img" aria-label={label} className="text-ui-success" />;
    case "failed":
      return <WarningCircleIcon size={16} role="img" aria-label={label} className="text-ui-danger" />;
    case "stopped":
      return <ProhibitIcon size={16} role="img" aria-label={label} />;
  }
};

/** What it came to, or what it waits for: a state is said in words where nothing else says it. */
const wordsOf = ({ status, line }: WorkRow): string | undefined => line ?? (status === "waiting" || status === "failed" ? SESSIONS_WORK_STATUS_LABELS[status] : undefined);

const Work = ({ row, chatId }: { row: WorkRow; chatId: string }): JSX.Element => {
  const nav = useNav();
  const stop = useStop(row.canStop ? row.memberId : undefined);
  const { status, since, durationMs, followUpLine } = row;
  return (
    <Row
      start={row.kind && <ProviderMark provider={row.kind} size={16} />}
      title={<span dir="auto">{row.title}</span>}
      note={
        <>
          {/* Why it failed is said nowhere else: it is not cut. */}
          <span className={cn("block", status !== "failed" && "line-clamp-2")}>
            <span className="me-1 inline-flex items-center gap-1.5 align-top text-quiet tabular-nums">
              <span className="flex h-lh items-center"><StatusMark status={status} /></span>
              {since ? <Elapsed since={since} /> : durationMs !== undefined && lengthOf(durationMs)}
            </span>{" "}
            <span dir="auto" className={cn(row.lineMuted && "text-quiet")}>{stop?.isPressed ? "Stopping…" : wordsOf(row)}</span>
          </span>
          {followUpLine && <span dir="auto" className="line-clamp-2">{followUpLine}</span>}
        </>
      }
      onClick={() => nav.go({ kind: "session", chatId, memberId: row.memberId, messageId: row.messageId })}
      action={stop && <Button variant="text" busy={stop.isPressed} aria-label={`Stop ${row.title}`} onClick={stop.press}>Stop</Button>}
    />
  );
};

/** Tasks the main session gave, or its answer to a member: each row opens the member's session there. */
export const WorkRows = ({ label, rows, chatId }: { label: string; rows: readonly WorkRow[]; chatId: string }): JSX.Element => (
  <div className="flex flex-col gap-2">
    <p className="text-caption text-quiet">{label}</p>
    <Rows label={label}>{rows.map((row) => <Work key={row.id} row={row} chatId={chatId} />)}</Rows>
  </div>
);
