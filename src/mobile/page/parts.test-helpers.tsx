// Every part of the kit on one page, inside the real frame of the app. Not in
// the build: npx vite --config vite.mobile.config.mts, then /parts.html.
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
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { CopyButton } from "../kit/copy";
import { Disclosure } from "../kit/disclosure";
import { Field } from "../kit/field";
import { Logo, ProviderMark, SignalMark } from "../kit/marks";
import { Menu, MenuItem } from "../kit/menu";
import { Option, Options, Switch } from "../kit/option";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import { Empty, StatusLine } from "../kit/status";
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
      {chosen === 2 && <Field label="Your answer" kind="lines" value={own} onChange={setOwn} />}
    </Sheet>
  );
};

const Command = (): JSX.Element => (
  <Sheet title="Codex asks for approval" start={<ProviderMark provider="codex-cli" size={18} />}
    footer={<>
      <Button variant="primary" className="w-full text-answer">Allow once</Button>
      <Button className="w-full flex-col gap-0 text-answer">Allow for this Codex session<span className="text-note text-ui-text-2">Also allows the same command again, until the session ends</span></Button>
      <Button className="text-answer">Deny</Button><Button className="text-answer">Cancel</Button>
    </>}>
    <div className="flex items-start rounded-ui-8 bg-ui-code ps-3 font-mono text-command"><span className="flex-1 py-3">wrangler pages deployment delete --older-than 30d --yes</span><CopyButton text="wrangler" /></div>
  </Sheet>
);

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
      <Header title={<span className="flex items-center gap-3"><Logo />Parts</span>} refreshing={refreshing}
        tools={<IconButton icon={UsersIcon} label="Chat" onClick={() => nav.go({ kind: "chat", chatId: "parts" })} />} />
      <Body onRefresh={refresh} refreshing={refreshing}>
        <div className="grid gap-4 p-4">
          <div className="flex flex-wrap gap-2">
            <Button variant="primary">Start chat</Button><Button>Try again</Button><Button variant="danger">Remove machine</Button><Button variant="text">Add note</Button>
            <Button variant="primary" busy>Submit</Button><Button variant="primary" disabled>Start chat</Button>
          </div>
          <Rows label="Setup">
            <Row start={<FolderIcon size={20} />} caption="Project" title="storefront-web" onClick={() => nav.show({ name: "requests", id: "question" })} />
            <Row start={<ProviderMark provider="claude-code" size={20} />} caption="Claude Code" title="Opus 5.6" value="High" onClick={() => nav.show({ name: "model" })} />
            <Row start={<SignalMark signal="running" />} title="Checkout: payment fails after a declined card" note="Working on it" action={<Button variant="text">Stop</Button>} />
            <Switch title="Plan mode" note="It reads and proposes, and changes nothing." on={on} onChange={setOn} />
          </Rows>
          <div className="flex items-center gap-4">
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
      <Bar />
      <Layer name="requests">{() => <Question />}</Layer>
      <Layer name="chat-actions">{() => <Command />}</Layer>
      <Model />
    </>
  );
};

const Chat = (): JSX.Element => {
  const nav = useNav();
  const title = useRef<HTMLButtonElement>(null);
  const menuOpen = useStore(nav.where, ({ layers }) => layers.length > 0);
  const [text, setText] = useState("");
  return (
    <>
      <Header title="Retry policy for failed charges in the billing service, second attempt" detail={<span className="flex items-center gap-1"><ProviderMark provider="claude-code" size={14} />Opus 5.6</span>}
        menu={{ anchor: title, open: menuOpen, onOpen: () => nav.show({ name: "chat-menu" }) }} tools={<IconButton icon={UsersIcon} label="Members" />} />
      <Body><Empty icon={ArchiveIcon} title="No messages yet" note="Write the first one below." action={<Button>Try again</Button>} /></Body>
      <Foot><Field label="Message" hideLabel kind="lines" placeholder="Ask anything" value={text} onChange={setText} /></Foot>
      <Layer name="chat-menu">
        {() => (
          <Menu anchor={title} label="Chat">
            <MenuItem icon={GitForkIcon} onSelect={() => nav.replace({ kind: "new-chat" })}>Fork to new chat</MenuItem>
            <MenuItem icon={ArchiveIcon} disabled note="The computer is offline." onSelect={() => undefined}>Archive</MenuItem>
          </Menu>
        )}
      </Layer>
    </>
  );
};

const Broken = (): JSX.Element => { throw new Error("A screen that fails."); };

const screenOf = (place: Place): JSX.Element =>
  place.kind === "chats" ? <Parts /> : place.kind === "chat" ? <Chat /> : place.kind === "settings" ? <Broken /> : <><Header title={place.kind} /><Body>{null}</Body></>;

createRoot(document.getElementById("root")!).render(<App nav={createNav(window, { kind: "chats" })} phone={undefined} screenOf={screenOf} />);
