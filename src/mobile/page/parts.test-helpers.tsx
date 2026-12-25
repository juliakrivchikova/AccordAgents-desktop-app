// Every part of the kit in the real frame of the app, without data. Not in the
// build: npx vite --config vite.mobile.config.mts, then /parts.html.
// scripts/phone-app.test.mjs walks through it.
import { ArchiveIcon, FolderIcon, GitForkIcon, PushPinIcon, UsersIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../styles/phone.css";
import { App } from "../app/app";
import { Bar } from "../app/bar";
import { createNav } from "../app/history";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import type { Place } from "../app/places";
import { Body, Foot, Header } from "../app/screen";
import { Button, IconButton } from "../kit/button";
import { CopyButton } from "../kit/copy";
import { Disclosure } from "../kit/disclosure";
import { Field } from "../kit/field";
import { Logo, ProviderMark, SignalMark } from "../kit/marks";
import { Menu, MenuItem } from "../kit/menu";
import { Option, Options, Switch } from "../kit/option";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import { StatusLine } from "../kit/status";
import { useToast } from "../kit/toast";
import { useLongPress } from "../kit/touch";

const ANSWERS = [
  { title: "Four tries in ten days", badge: "Recommended", note: "Days 1, 3, 6 and 10, in the customer's morning. Keeps about 97% of what we recover now." },
  { title: "Once a week for a month", note: "Fewest emails. Recovers about 12% less." },
  { title: "Write your own answer" }
];

const Question = (): JSX.Element => {
  const nav = useNav();
  const [chosen, choose] = useState(0);
  const [own, setOwn] = useState("");
  return (
    <Sheet title="How should we retry a failed charge?" start={<ProviderMark provider="claude-code" size={18} />}
      footer={<><Button className="text-answer" onClick={nav.close}>Cancel</Button><Button variant="primary" className="text-answer" onClick={nav.close}>Submit</Button></>}>
      <Options label="How should we retry a failed charge?">
        {ANSWERS.map((answer, index) => <Option key={answer.title} {...answer} checked={chosen === index} onSelect={() => choose(index)} />)}
      </Options>
      {chosen === 2 && <div className="pt-2"><Field label="Your answer" kind="lines" value={own} onChange={setOwn} /></div>}
    </Sheet>
  );
};

const Command = (): JSX.Element => {
  const nav = useNav();
  const say = useToast();
  const answer = (word: string) => (): void => {
    nav.close();
    say(word);
  };
  return (
    <Sheet title="Codex asks for approval" start={<ProviderMark provider="codex-cli" size={18} />}
      footer={<>
        <Button variant="primary" className="w-full text-answer" onClick={answer("Allowed once")}>Allow once</Button>
        <Button className="w-full flex-col gap-0 text-answer" onClick={answer("Allowed for the session")}>Allow for this Codex session<span className="text-note text-ui-text-2">Also allows the same command again, until the session ends</span></Button>
        <Button className="text-answer" onClick={answer("Denied")}>Deny</Button><Button className="text-answer" onClick={nav.close}>Cancel</Button>
      </>}>
      <div className="flex items-start rounded-ui-8 bg-ui-code ps-3 font-mono text-command"><span className="flex-1 py-3">wrangler pages deployment delete --older-than 30d --yes</span><CopyButton text="wrangler" /></div>
    </Sheet>
  );
};

const Model = (): JSX.Element => {
  const nav = useNav();
  return (
    <Layer name="model">
      {(_, over) => (
        <Sheet title={over ? "Effort" : "Model"}>
          <Rows>
            {over
              ? ["Low", "Medium", "High"].map((effort) => <Row key={effort} title={effort} selected={effort === "High"} onClick={nav.back} />)
              : <Row title="Effort" value="High" onClick={() => nav.show({ name: "model-picker" })} />}
          </Rows>
          {!over && Array.from({ length: 12 }, (_, index) => <Row key={index} title={`Setting ${index + 1}`} note="What it changes" />)}
        </Sheet>
      )}
    </Layer>
  );
};

const Parts = (): JSX.Element => {
  const nav = useNav();
  const [text, setText] = useState("");
  const [on, setOn] = useState(true);
  const [open, setOpen] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = (): void => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 1500);
  };
  const hold = useLongPress(() => nav.show({ name: "chat-actions" }));
  return (
    <>
      <Header title={<span className="flex items-center gap-2"><Logo />Parts</span>} refreshing={refreshing}
        tools={<IconButton icon={UsersIcon} label="Members" />} />
      <Body onRefresh={refresh} refreshing={refreshing}>
        <div className="grid gap-4 p-4">
          <div className="flex flex-wrap gap-2">
            <Button variant="primary">Start chat</Button><Button>Try again</Button><Button variant="danger">Remove machine</Button><Button variant="text">Add note</Button>
            <Button variant="primary" busy>Submit</Button><Button variant="primary" disabled>Start chat</Button>
          </div>
          <Rows label="Setup">
            <Row title="A chat" onClick={() => nav.go({ kind: "chat", chatId: "example" })} />
            <Row start={<FolderIcon size={20} />} caption="Project" title="storefront-web" onClick={() => nav.show({ name: "requests", id: "question" })} />
            <Row start={<ProviderMark provider="claude-code" size={20} />} caption="Claude Code" title="Opus 5.6" value="High" onClick={() => nav.show({ name: "model" })} />
            <Row start={<SignalMark signal="running" />} title="Checkout: payment fails after a declined card" note="Working on it" action={<Button variant="text">Stop</Button>} />
            <Row title="A document" onClick={() => nav.go({ kind: "document", chatId: "example", documentId: "plan" })} />
            <Switch title="Plan mode" note="It reads and proposes, and changes nothing." on={on} onChange={setOn} />
          </Rows>
          <div className="flex flex-wrap items-center gap-4">
            {(["urgent", "running", "waiting", "unread"] as const).map((signal) => <SignalMark key={signal} signal={signal} />)}
            {(["claude-code", "codex-cli", "gemini-cli", "grok-cli"] as const).map((provider) => <ProviderMark key={provider} provider={provider} size={18} />)}
            <CopyButton text="Copied text" label="Copy" />
          </div>
          <StatusLine mark="busy">Looking for new messages</StatusLine>
          <StatusLine tone="danger" mark="dot" action={{ label: "Try again", onClick: refresh }}>The server refused it.</StatusLine>
          <Field label="Pairing link" kind="link" value={text} onChange={setText} placeholder="https://" error={text === "wrong" ? "This is not a pairing link." : undefined} help="From Settings, Device Pairing on the computer." />
          <div {...hold}><Disclosure className="bg-ui-sidebar px-4" label={<><PushPinIcon size={16} />Pinned</>} open={open} onToggle={() => setOpen(!open)}><Row title="Hold the line above" note="It opens its actions" /></Disclosure></div>
          <Field label="Message" kind="lines" value={text} onChange={setText} />
        </div>
      </Body>
      <Bar current="chats" />
      <Layer name="requests">{() => <Question />}</Layer>
      <Layer name="chat-actions">{() => <Command />}</Layer>
      <Model />
    </>
  );
};

/** Longer than any screen, with a field at its end. */
const Members = (): JSX.Element => {
  const [name, setName] = useState("");
  return (
    <Sheet title="Members" fill>
      <Rows>{Array.from({ length: 16 }, (_, index) => <Row key={index} title={`Member ${index + 1}`} note="Idle" />)}</Rows>
      <div className="pt-4"><Field label="Name" value={name} onChange={setName} error={name === "wrong" ? "There is no such member in this chat, and none in the ones before it." : undefined} /></div>
    </Sheet>
  );
};

const Chat = ({ chatId }: { chatId: string }): JSX.Element => {
  const nav = useNav();
  const title = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  return (
    <>
      <Header title="Retry policy for failed charges in the billing service, second attempt" detail={<span className="flex items-center gap-1"><ProviderMark provider="claude-code" size={14} />Opus 5.6</span>}
        menu={{ anchor: title, layer: "chat-menu" }} tools={<IconButton icon={UsersIcon} label="Members" onClick={() => nav.show({ name: "members" })} />} />
      <Body>
        <div className="grid gap-4 p-4 text-reading">
          <p>The numbers are in <a href="https://example.com/july" className="font-medium text-ui-link">the July report</a>, and the rest follows from them.</p>
          <Button onClick={() => nav.go({ kind: "thread", chatId, rootId: "first" })}>1 reply</Button>
          <Button onClick={() => nav.show({ name: "picture" })}>A picture that is not there</Button>
        </div>
      </Body>
      <Foot className="grid gap-2">
        <Rows><Row title="1 request" onClick={() => nav.show({ name: "requests" })} /></Rows>
        <Field label="Message" hideLabel kind="lines" placeholder="Ask anything" value={text} onChange={setText} />
      </Foot>
      <Layer name="chat-menu">
        {() => (
          <Menu anchor={title} label="Chat">
            <MenuItem icon={GitForkIcon} onSelect={() => nav.replace({ kind: "new-chat" })}>Fork to new chat</MenuItem>
            <MenuItem icon={ArchiveIcon} disabled note="The computer is offline." onSelect={() => undefined}>Archive</MenuItem>
          </Menu>
        )}
      </Layer>
      <Layer name="members">{() => <Members />}</Layer>
      <Layer name="requests">{() => <Command />}</Layer>
      <Layer name="picture">{() => null}</Layer>
    </>
  );
};

/** A list that fits the screen. */
const Settings = (): JSX.Element => {
  const nav = useNav();
  const [reads, setReads] = useState(0);
  const hold = useLongPress(() => nav.show({ name: "send-log" }));
  return (
    <>
      <Header title="Settings" detail={`Read ${reads} times`} />
      <Body onRefresh={() => setReads(reads + 1)}>
        <div className="p-4"><Rows><div {...hold}><Row title="Hold this line" onClick={() => nav.go({ kind: "accord", chatId: "broken", launchId: "l" })} /></div><Row title="Send log" onClick={() => nav.show({ name: "send-log" })} /></Rows></div>
      </Body>
      <Bar current="settings" />
      <Layer name="send-log">{() => <Sheet title="Send log" footer={<Button onClick={nav.close}>Done</Button>}>Nothing was refused.</Sheet>}</Layer>
    </>
  );
};

/** A long text that a newer one replaces while it is read. */
const Document = (): JSX.Element => {
  const [version, setVersion] = useState(1);
  return (
    <>
      <Header title="A document" detail={`Version ${version}`} />
      <Body><div key={version} className="grid gap-4 p-4 text-reading">{Array.from({ length: 60 }, (_, index) => <p key={index}>Line {index + 1} of version {version}</p>)}</div></Body>
      <Foot><Button onClick={() => setVersion(version + 1)}>New version</Button></Foot>
    </>
  );
};

const Broken = (): JSX.Element => { throw new Error("A screen that fails."); };

const screenOf = (place: Place): JSX.Element => {
  switch (place.kind) {
    case "chats": return <Parts />;
    case "chat": return <Chat chatId={place.chatId} />;
    case "settings": return <Settings />;
    case "document": return <Document />;
    case "accord": return <Broken />;
    default: return <><Header title={place.kind} /><Body>{null}</Body></>;
  }
};

createRoot(document.getElementById("root")!).render(<App nav={createNav(window, { kind: "chats" })} phone={undefined} screenOf={screenOf} />);
