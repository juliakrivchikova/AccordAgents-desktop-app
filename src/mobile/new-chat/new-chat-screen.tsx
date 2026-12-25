import { Body, Header } from "../app/screen";
import { MessageField } from "../composer/message-field";

export const NewChatScreen = (): JSX.Element => (
  <>
    <Header title="New chat" />
    <Body>{null}</Body>
    <div className="px-4 py-2"><MessageField place="new-chat" label="First message" blocked="Not ready yet" onSend={() => {}} /></div>
  </>
);
