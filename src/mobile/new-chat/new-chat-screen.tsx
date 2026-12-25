import { FolderIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { Delayed } from "@/components/ui/delayed";
import { Skeleton } from "@/components/ui/skeleton";
import { useNav, usePhone } from "../app/nav";
import { Body, Foot, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { MessageField } from "../composer/message-field";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Logo, ProviderMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { FIRST_LOAD_DELAY_MS, StatusLine } from "../kit/status";
import { MembersSheet } from "./members-sheet";
import { ModelSheet } from "./model-sheet";
import { ProjectSheet } from "./project-sheet";
import { entriesOf, nameOf, projectsOf, setupOf, type MembersSetup, type Picks, type Setup } from "./setup";
import { useOffer } from "./use-offer";

const UNTOUCHED: Picks = {};

/** A chat before it is one: where it works, what runs it and the first message, which starts it. */
export const NewChatScreen = (): JSX.Element => {
  const nav = useNav();
  const { drafts, queue } = usePhone();
  const draft = useStore(drafts.all)["new-chat"];
  const [found] = useState(draft);
  const [picks, setPicks] = useState(UNTOUCHED);
  const hasLayer = useStore(nav.where, ({ layers }) => layers.length > 0);
  const { offered, refusal, isReading, readAgain } = useOffer(picks !== UNTOUCHED || draft !== found || hasLayer);
  const setup = offered && setupOf(offered, picks, draft?.text ?? "");
  const isStarting = useRef(false);
  const [failure, setFailure] = useState<{ words: string; draft: typeof draft; picks: Picks }>();
  const pick = (picked: Picks): void => setPicks({ ...picks, ...picked });

  const start = async (): Promise<void> => {
    if (!offered || !setup || !draft || isStarting.current) return;
    isStarting.current = true;
    const entries = entriesOf(offered, setup, draft);
    try {
      await queue.add(entries);
      drafts.clear("new-chat", draft);
      nav.replace({ kind: "chat", chatId: entries[0].conversationId });
    } catch (error) {
      isStarting.current = false;
      setFailure({ words: `Could not start the chat: ${error instanceof Error ? error.message : String(error)}`, draft, picks });
    }
  };

  const members = setup?.members;
  // Not those named in the message: they go when their name does.
  const ticked = picks.members ?? [];
  return (
    <>
      <Header title="New chat" />
      <Body refreshing={offered && isReading} loading={!offered && !refusal ? "Reading what your computer offers" : undefined}>
        <div className="flex flex-1 flex-col px-4 py-4 [@container_usable_(height<535px)]:py-2">
          <div className="m-auto flex flex-col items-center gap-3 py-6 text-center [@container_usable_(height<535px)]:hidden">
            <Logo size={44} />
            <h2 className="text-page">What are you working on?</h2>
          </div>
          {refusal ? (
            <div className="grid justify-items-center gap-3 text-center">
              <StatusLine tone="danger">{refusal}</StatusLine>
              <Button busy={isReading} onClick={readAgain}>Try again</Button>
            </div>
          ) : <SetupRows setup={setup} projectName={offered && projectsOf(offered.options).find(({ path }) => path === setup?.project)?.label} />}
        </div>
      </Body>
      <WaitingRequests />
      <Foot>
        {failure && failure.draft === draft && failure.picks === picks && <div className="pb-2"><StatusLine tone="danger">{failure.words}</StatusLine></div>}
        <MessageField place="new-chat" label="Write your first message" action="Start chat" members={members?.nameable} blocked={setup ? setup.refusal : ""} onSend={() => void start()} />
      </Foot>
      {offered && setup && <ProjectSheet projects={projectsOf(offered.options)} project={setup.project} onPick={(project) => pick({ project })} />}
      {setup?.lead && <ModelSheet setup={setup.lead} onPick={(lead) => pick({ lead })} />}
      {members && <MembersSheet setup={members} onToggle={(id) => pick({ members: ticked.includes(id) ? ticked.filter((other) => other !== id) : [...ticked, id] })} />}
    </>
  );
};

/** The project and who works in it. Without `setup` it is still being read: the rows keep their place. */
const SetupRows = ({ setup, projectName }: { setup?: Setup; projectName?: string }): JSX.Element => {
  const nav = useNav();
  const unread = <span className="flex h-6 items-center"><Delayed delayMs={FIRST_LOAD_DELAY_MS}><Skeleton className="h-4 w-32" /></Delayed></span>;
  const { lead, members, note } = setup ?? {};
  return (
    <>
      <Rows label="What the chat starts with">
        <Row caption="Project" start={<FolderIcon size={20} aria-hidden />} title={setup ? projectName ?? "No project" : unread}
          onClick={setup && (() => nav.show({ name: "project" }))} />
        {members ? <Row caption="Members" start={<Faces members={members} />} title={[members.lead, ...members.chosen.map(({ participant }) => participant)].map(nameOf).join(", ")}
          onClick={() => nav.show({ name: "members" })} />
          : lead ? <Row caption={lead.provider.label} start={<ProviderMark provider={lead.provider.kind} size={20} />}
            title={<>{lead.model}{lead.effort && <span className="ms-2 text-body text-ui-text-2">{lead.effort}</span>}</>} onClick={() => nav.show({ name: "model" })} />
            : <Row caption="Model" start={<span className="size-5" />} title={unread} />}
      </Rows>
      {note && <p className="pt-2 text-note text-ui-text-2">{note}</p>}
      {members && members.left.length > 0 && (
        <p className="pt-2 text-note text-ui-text-2">Not in this project, so left out: {members.left.join(", ")}.</p>
      )}
      {!members && (
        <p className="flex items-center justify-center gap-2 pt-3 text-caption text-quiet">
          {lead ? <><SlidersHorizontalIcon size={16} aria-hidden className="shrink-0" />{lead.mode}</> : "\u00a0"}
        </p>
      )}
    </>
  );
};

/** The first three, and how many more. */
const Faces = ({ members: { lead, chosen } }: { members: MembersSetup }): JSX.Element => {
  const kinds = [lead, ...chosen.map(({ participant }) => participant)].map(({ kind }) => kind);
  return (
    <span className="flex items-center gap-1">
      {kinds.slice(0, 3).map((kind, index) => <ProviderMark key={index} provider={kind} size={20} />)}
      {kinds.length > 3 && <span className="text-caption text-quiet">+{kinds.length - 3}</span>}
    </span>
  );
};
