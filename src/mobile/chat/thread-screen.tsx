import { Body, Header } from "../app/screen";

export const ThreadScreen = (_props: { chatId: string; rootId: string; messageId?: string }): JSX.Element => <><Header title="Thread" /><Body>{null}</Body></>;
