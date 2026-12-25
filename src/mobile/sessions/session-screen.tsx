import { Body, Header } from "../app/screen";

export const SessionScreen = (_props: { chatId: string; memberId: string; messageId?: string }): JSX.Element => <><Header title="Session" /><Body>{null}</Body></>;
