import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Sheet } from "../kit/sheet";
import { groupFailures, KEPT_FAILURES, type SendFailureGroup } from "../queue/send-log";
import { thingsHaveNotArrived, thingsOwed, timeOfTry, triesOf, whatFailed } from "./send-log-words";

const Try = ({ group }: { group: SendFailureGroup }): JSX.Element => (
  <li className="grid gap-0.5 py-3">
    <span className="flex gap-2 text-caption text-quiet">
      <time dateTime={group.at} className="shrink-0">{timeOfTry(group.at)}</time>
      {group.chatTitle && <span dir="auto" className="min-w-0 truncate">{group.chatTitle}</span>}
    </span>
    <span dir="auto" className="text-row">{whatFailed(group)}</span>
    <span dir="auto" className="text-note text-ui-text-2">{group.reason}</span>
    {group.count > 1 && <span className="text-caption text-quiet tabular-nums">{triesOf(group)}</span>}
  </li>
);

const SendLogSheet = (): JSX.Element => {
  const { queue, sendLog } = usePhone();
  const owed = useStore(queue.state, ({ entries }) => thingsOwed(entries));
  const failures = useStore(sendLog.failures);
  return (
    <Sheet title="Send log">
      <p role="status" className="text-note text-ui-text-2">
        {owed > 0 ? `${thingsHaveNotArrived(owed)}. It is tried again while the app is open.` : "Everything you sent has reached your server."}
      </p>
      {failures.length > 0
        ? <ul className="divide-y divide-ui-border-subtle">{groupFailures(failures).map((group) => <Try key={`${group.entryId} ${group.firstAt}`} group={group} />)}</ul>
        : <p className="py-10 text-center text-note text-ui-text-2">Nothing failed to send.</p>}
      <p className="text-caption text-quiet">This phone keeps the newest {KEPT_FAILURES} failed tries.</p>
    </Sheet>
  );
};

/** Opens the log; with it, she has seen what her server did not take. The screen draws <SendLogLayer /> too. */
export const useOpenSendLog = (): (() => void) => {
  const nav = useNav();
  const { sendLog } = usePhone();
  return () => {
    sendLog.markSeen();
    nav.show({ name: "send-log" });
  };
};

export const SendLogLayer = (): JSX.Element => <Layer name="send-log">{() => <SendLogSheet />}</Layer>;
