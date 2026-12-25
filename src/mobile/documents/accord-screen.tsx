import { useNav, usePhone } from "../app/nav";
import { Body, Header } from "../app/screen";
import { accordProgressStatus } from "../../shared/accordProgress";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Empty, Loading } from "../kit/status";
import { wordsIn } from "../view/names";
import { AccordSteps } from "./accord-steps";

/** The newest Accord of a chat by itself, without a composer: it is followed here, and closed nowhere on the phone. */
export const AccordScreen = ({ chatId }: { chatId: string }): JSX.Element => {
  const nav = useNav();
  const phone = usePhone();
  const chat = useStore(phone.chat);
  const accord = useStore(phone.documents, ({ newest }) => newest);
  const isRead = useStore(phone.data.opened, (opened) => opened[chatId]?.page !== undefined);
  if (chat?.id !== chatId || !accord) {
    return (
      <>
        <Header title="Accord" />
        <Body>{isRead ? <Empty title="No Accord in this chat" action={<Button onClick={nav.back}>Back to chat</Button>} /> : <Loading label="Loading Accord" />}</Body>
      </>
    );
  }
  return (
    <>
      <Header title="Accord" detail={wordsIn(chat, accordProgressStatus(accord.progress))} />
      <Body>
        <div className="flex flex-col gap-2 px-4 py-3">
          <h2 dir="auto" className="text-page wrap-anywhere">{accord.progress.title}</h2>
          <AccordSteps accord={accord} chat={chat} />
        </div>
      </Body>
    </>
  );
};
