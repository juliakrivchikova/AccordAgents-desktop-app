import { Bar } from "../app/bar";
import { useNav, usePhone } from "../app/nav";
import { Body, Header } from "../app/screen";
import { useStore } from "../data/store";
import { Row, Rows } from "../kit/row";
import { UrgentAlerts } from "../alerts/urgent-alerts";
import { AlertsRow } from "../settings/alerts-row";

export const ChatsScreen = (): JSX.Element => {
  const nav = useNav();
  const chats = useStore(usePhone().chats);
  return (
    <>
      <Header title="Chats" />
      <Body>
        <UrgentAlerts />
        <AlertsRow />
        <Rows>{chats.map((chat) => <Row key={chat.id} title={chat.title} onClick={() => nav.go({ kind: "chat", chatId: chat.id })} />)}</Rows>
      </Body>
      <Bar current="chats" />
    </>
  );
};
