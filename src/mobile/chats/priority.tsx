import { formatCompactRelativeTime } from "../../shared/timeWords";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { SignalMark } from "../kit/marks";
import { Row } from "../kit/row";
import { cardLabel } from "../view/cards";
import { nextRequest, type ListedChat } from "../view/chats";
import { namesIn } from "../view/names";
import { useEnter } from "./use-chats";

const NextRequest = ({ listed, now }: { listed: ListedChat; now: number }): JSX.Element => {
  const enter = useEnter();
  const { chat, requests: [first] } = listed;
  return (
    <Row
      start={<SignalMark signal="waiting" />}
      caption={first && (
        <span className="flex justify-between gap-x-3 text-note text-ui-warning narrow:flex-wrap">
          <span dir="auto" className="min-w-0 max-w-full truncate font-medium">{cardLabel(first, namesIn(chat))}</span>
          <time dateTime={first.createdAt} className="shrink-0">{formatCompactRelativeTime(first.createdAt, now)}</time>
        </span>
      )}
      title={<span dir="auto" className="line-clamp-1 narrow:line-clamp-2">{chat.title}</span>}
      onClick={() => enter(listed)}
    />
  );
};

/** What cannot wait, above the pins: urgent alerts and the next request, as rows of one frame. Nothing, and no room, when nobody waits. */
export const Priority = ({ listed, now }: { listed: readonly ListedChat[]; now: number }): JSX.Element => {
  const next = nextRequest(listed);
  return (
    <div className="mx-4 my-3 divide-y divide-ui-border overflow-clip rounded-ui-12 border border-ui-border shadow-ui-sm empty:hidden">
      <UrgentAlerts />
      {next && <NextRequest listed={next} now={now} />}
    </div>
  );
};
