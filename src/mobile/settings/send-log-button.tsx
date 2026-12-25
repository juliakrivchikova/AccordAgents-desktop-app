import { WarningCircleIcon } from "@phosphor-icons/react";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { IconButton } from "../kit/button";
import { pointsAtLog } from "../queue/send-log";
import { SendLogLayer, useOpenSendLog } from "./send-log";
import { thingsHaveNotArrived } from "./send-log-words";

/** In a chat's header, while something she sent does not get through or was not taken, with the sheet it opens. */
export const SendLogButton = (): JSX.Element => {
  const { queue, sendLog } = usePhone();
  const openLog = useOpenSendLog();
  const { entries } = useStore(queue.state);
  const points = pointsAtLog(entries, useStore(sendLog.failures), useStore(sendLog.seenAt));
  const label = points && {
    failing: thingsHaveNotArrived(entries.filter((entry) => entry.status === "queued" && entry.failedAt).length),
    "not-started": "a chat you started did not start",
    refused: "your server did not take something you sent"
  }[points];
  return (
    <>
      {label && <IconButton icon={WarningCircleIcon} label={`Send log: ${label}`} className="text-ui-danger" onClick={openLog} />}
      <SendLogLayer />
    </>
  );
};
