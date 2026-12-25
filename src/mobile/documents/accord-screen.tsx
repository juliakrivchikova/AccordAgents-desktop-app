import { accordProgressStatus } from "../../shared/accordProgress";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { useNav, usePhone } from "../app/nav";
import { Body, Dock, Header } from "../app/screen";
import { useNames } from "../app/use-names";
import { WaitingRequests } from "../cards/waiting-requests";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Empty, Loading } from "../kit/status";
import { wordsIn } from "../view/names";
import { AccordSteps } from "./accord-steps";

/** One Accord by itself, without a composer: it is followed here, and closed nowhere on the phone. */
export const AccordScreen = ({ chatId, launchId }: { chatId: string; launchId: string }): JSX.Element => {
  const nav = useNav();
  const phone = usePhone();
  const names = useNames();
  const chat = useStore(phone.chat);
  const accord = useStore(phone.documents, ({ accords }) => accords[launchId]);
  const isRead = useStore(phone.data.opened, (opened) => opened[chatId]?.page !== undefined);
  if (chat?.id !== chatId || !accord) {
    return (
      <>
        <Header title="Accord" />
        <Body>
          {isRead ? <Empty title="This Accord is not on this phone" note="Scroll up in the chat to load its messages." action={<Button onClick={nav.back}>Back</Button>} />
            : <Loading label="Loading Accord" />}
        </Body>
      </>
    );
  }
  return (
    <>
      <Header title="Accord" detail={wordsIn(names, accordProgressStatus(accord.progress))} />
      <Body>
        <div className="flex flex-col gap-2 px-4 py-3">
          <h2 dir="auto" className="text-page wrap-anywhere">{accord.progress.title}</h2>
          <AccordSteps accord={accord} chat={chat} />
        </div>
      </Body>
      <Dock>
        <UrgentAlerts chatId={chat.id} />
        <WaitingRequests chat={chat} />
      </Dock>
    </>
  );
};
