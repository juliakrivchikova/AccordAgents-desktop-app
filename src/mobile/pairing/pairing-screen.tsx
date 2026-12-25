import { QrCodeIcon } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Body } from "../app/screen";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Logo } from "../kit/marks";
import { Empty, StatusLine } from "../kit/status";
import { serverName } from "../storage/pairing";
import type { Entrance, EntranceState } from "./entrance";
import { Scanner } from "./scanner";

type At<K extends EntranceState["at"]> = Extract<EntranceState, { at: K }>;

const focused = (heading: HTMLElement | null): void => heading?.focus({ preventScroll: true });

/** `typing`: has a field, for which the few lines over the keyboard are. */
const Card = ({ title, typing = false, children }: { title: string; typing?: boolean; children: ReactNode }): JSX.Element => (
  <Body>
    <div className={cn("m-auto grid w-full max-w-100 gap-4 px-6 py-10 compact:py-4", typing && "keyboard:py-4")}>
      <span className={cn("contents", typing && "keyboard:hidden")}><Logo size={40} /></span>
      <h1 ref={focused} tabIndex={-1} className="text-page outline-none">{title}</h1>
      {children}
    </div>
  </Body>
);

const Text = ({ children }: { children: ReactNode }): JSX.Element => <p className="text-body text-ui-text-2">{children}</p>;

const Host = ({ of }: { of: { hubUrl: string } }): JSX.Element => <strong dir="ltr" className="font-semibold text-ui-text">{new URL(of.hubUrl).host}</strong>;

const PairingForm = ({ entrance, form: { note, link: tried = "", error } }: { entrance: Entrance; form: At<"form"> }): JSX.Element => {
  const [link, setLink] = useState(tried);
  const [scanning, setScanning] = useState(false);
  const [scanFailed, setScanFailed] = useState<string>();
  const read = (text: string): void => {
    setScanning(false);
    setScanFailed(undefined);
    setLink(text);
    if (text.trim()) entrance.read(text);
  };
  const scan = (): void => {
    // The keyboard would leave the camera half a screen.
    (document.activeElement as HTMLElement | null)?.blur();
    setScanFailed(undefined);
    setScanning(true);
  };
  return (
    <Card title={note ? "Pair this phone again" : "Pair this phone"} typing>
      {note && <p role="alert" className="text-body">{note}</p>}
      {scanning
        ? <Scanner onRead={read} onFailed={(reason) => { setScanning(false); setScanFailed(reason); }} />
        : <div className="keyboard:hidden"><Text>Scan the code from your computer (Settings → Device Pairing) to connect this phone. An installed app has its own storage, so it pairs separately from the browser.</Text></div>}
      {scanning
        ? <Button onClick={() => setScanning(false)}>Cancel</Button>
        : <Button onClick={scan}><QrCodeIcon />{scanFailed ? "Scan again" : "Scan QR code"}</Button>}
      {scanFailed && <StatusLine tone="danger">{scanFailed}</StatusLine>}
      <Field label="Pairing link" kind="link" value={link} onChange={(text) => { setScanning(false); setLink(text); }} onEnter={() => read(link)} error={!scanning && !scanFailed && link === tried ? error : undefined} />
      <Button variant="primary" disabled={!link.trim()} onClick={() => read(link)}>Pair this device</Button>
    </Card>
  );
};

const Question = ({ entrance, asked: { invite, current, working } }: { entrance: Entrance; asked: At<"question"> }): JSX.Element => {
  const kind = !current ? "new" : serverName(current) === serverName(invite) ? "again" : "other";
  const { title, text, yes, no } = {
    new: {
      title: "Pair this phone?", yes: "Pair", no: "Cancel",
      text: <Text>Pair this phone with the server at <Host of={invite} />? Continue only if you made this code on your computer just now.</Text>
    },
    again: {
      title: "Pair this phone again?", yes: "Pair again", no: "Cancel",
      text: <Text>Pair this phone again with your server at <Host of={invite} />? Its chats stay as they are.</Text>
    },
    other: {
      title: "Replace this phone's pairing?", yes: "Replace pairing", no: "Keep current pairing",
      text: current && <Text>This phone is paired with your server at <Host of={current} />. Pair it with the server at <Host of={invite} /> instead? The chats on this phone and anything not sent yet are cleared, and it uses only the new server from then on.</Text>
    }
  }[kind];
  return (
    <Card title={title}>
      {text}
      <div className="grid gap-2">
        <Button variant={kind === "other" ? "danger" : "primary"} disabled={working} onClick={() => void entrance.pair()}>{yes}</Button>
        <Button disabled={working} onClick={() => void entrance.dismiss()}>{no}</Button>
      </div>
      {/* Its place is kept: the buttons do not move under her finger. */}
      <div className="min-h-5">{working && <StatusLine mark="busy">Pairing with the server at {new URL(invite.hubUrl).host}…</StatusLine>}</div>
    </Card>
  );
};

/** This phone did not let the app read what it keeps there. */
export const DidNotOpen = (): JSX.Element => (
  <Empty title="AccordAgents did not open" note="This phone did not let it read its storage." action={<Button onClick={() => location.reload()}>Try again</Button>} />
);

/** Stands in place of the app while this phone is not paired, and while a code asks to pair it. */
export const PairingScreen = ({ entrance }: { entrance: Entrance }): JSX.Element | null => {
  const now = useStore(entrance.state);
  switch (now.at) {
    case "app":
      return null;
    case "form":
      return <PairingForm entrance={entrance} form={now} />;
    case "question":
      return <Question entrance={entrance} asked={now} />;
    case "failed":
      return (
        <Card title="This phone was not paired">
          <p role="alert" className="text-body">{now.reason}</p>
          {now.current && <Text>It is still paired with your server at <Host of={now.current} />, and its chats stay as they were.</Text>}
          <div className="grid gap-2">
            {now.again && <Button variant="primary" onClick={() => void entrance.pair()}>Try again</Button>}
            <Button onClick={() => void entrance.dismiss()}>Back to chats</Button>
          </div>
        </Card>
      );
    case "broken":
      return <DidNotOpen />;
  }
};
