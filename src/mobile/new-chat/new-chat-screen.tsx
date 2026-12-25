import { FolderIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { Delayed } from "@/components/ui/delayed";
import { Skeleton } from "@/components/ui/skeleton";
import { projectLabelForPath } from "../../shared/newChat";
import { useNav, usePhone } from "../app/nav";
import { Body, Foot, Header } from "../app/screen";
import { WaitingRequests } from "../cards/waiting-requests";
import { hasContent, MessageField } from "../composer/message-field";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Logo, ProviderMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { Empty, FIRST_LOAD_DELAY_MS, StatusLine } from "../kit/status";
import { messageRefusal } from "../queue/message";
import { Face, MembersSheet } from "./members-sheet";
import { ModelSheet } from "./model-sheet";
import { ProjectSheet } from "./project-sheet";
import { entriesOf, inProject, projectsOf, setupOf, type MemberOption, type Picks, type Setup } from "./setup";
import { useOffer } from "./use-offer";

const UNTOUCHED: Picks = {};

/** A chat before it is one: where it works, what runs it and the first message, which starts it. */
export const NewChatScreen = (): JSX.Element => {
  const nav = useNav();
  const { drafts, queue } = usePhone();
  const draft = useStore(drafts.all)["new-chat"];
  const [picks, setPicks] = useState(UNTOUCHED);
  const layers = useStore(nav.where, (where) => where.layers);
  const { offered, problem, isReading, readAgain } = useOffer(picks !== UNTOUCHED || hasContent(draft ?? {}) || layers.length > 0);
  const setup = offered && setupOf(offered, picks, draft?.text ?? "");
  const isStarting = useRef(false);
  const [failure, setFailure] = useState<{ words: string; draft: typeof draft; picks: Picks }>();

  const start = async (): Promise<void> => {
    if (!offered || !setup || !draft || isStarting.current) return;
    const { entries, participants } = entriesOf(offered, setup, draft);
    const refusal = messageRefusal(entries, participants);
    if (refusal) return setFailure({ words: refusal, draft, picks });
    isStarting.current = true;
    const { places } = nav.where.get();
    try {
      await queue.add(entries);
      drafts.clear("new-chat", draft);
      // She may have left while it was being kept.
      if (nav.where.get().places === places) nav.replace({ kind: "chat", chatId: entries[0]!.conversationId });
    } catch (error) {
      setFailure({ words: `Could not start the chat: ${error instanceof Error ? error.message : String(error)}`, draft, picks });
    }
    isStarting.current = false;
  };

  // Not those named in the message: they go when their name does.
  const ticked = picks.members ?? [];
  const toggle = (id: string): void => setPicks({ ...picks, members: ticked.includes(id) ? ticked.filter((other) => other !== id) : [...ticked, id] });
  const leftOut = picks.leftOut?.length ? `Not in this project, so left out: ${picks.leftOut.join(", ")}.` : undefined;
  return (
    <>
      <Header title="New chat" />
      <Body refreshing={offered && isReading} loading={!offered && isReading ? "Reading what your computer offers" : undefined}>
        {!offered && problem ? <Empty title="You cannot start a chat yet" note={problem} action={<Button onClick={readAgain}>Try again</Button>} /> : (
          <div className="flex flex-1 flex-col p-4 compact:py-2">
            {/* The greeting takes what the rows leave, and goes where that is too little for it. Out of the flow: Chrome asks a stretched box for its height before it is stretched. */}
            <div className="relative flex-1">
              <div className="absolute inset-0 [container-type:size]">
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center [@container_(height<calc(64px_+_5em))]:hidden">
                  <Logo size={44} />
                  <h2 className="text-page">What are you working on?</h2>
                </div>
              </div>
            </div>
            <SetupRows setup={setup} notes={[problem, setup?.note, leftOut]} projectName={offered && projectsOf(offered.options).find(({ path }) => path === setup?.project)?.label} />
          </div>
        )}
      </Body>
      <WaitingRequests />
      <Foot>
        {setup?.refusal && (
          <div className="flex flex-wrap items-center justify-end gap-x-2 pb-2">
            <div className="min-w-0 grow basis-[9rem]"><StatusLine tone="warning">{setup.refusal.words}</StatusLine></div>
            {setup.refusal.ofProject && <Button variant="text" className="-me-3 shrink-0 text-ui-link" onClick={() => nav.show({ name: "project" })}>Change project</Button>}
            {setup.refusal.ofPlace && <Button variant="text" className="-me-3 shrink-0 text-ui-link" onClick={() => nav.show({ name: "model" })}>Change place</Button>}
          </div>
        )}
        {failure && failure.draft === draft && failure.picks === picks && <div className="pb-2"><StatusLine tone="danger">{failure.words}</StatusLine></div>}
        <MessageField place="new-chat" label="Write your first message" action="Start chat" members={setup?.members?.nameable} blocked={setup && !setup.refusal ? undefined : ""} onSend={() => void start()} />
      </Foot>
      {offered && setup && <ProjectSheet projects={projectsOf(offered.options)} project={setup.project} onPick={(project) => setPicks(inProject(offered, picks, project))} />}
      {setup?.lead && <ModelSheet setup={setup.lead} onPick={(lead) => setPicks({ ...picks, lead })} />}
      {setup?.members && <MembersSheet options={setup.members.options} onToggle={toggle} />}
    </>
  );
};

/** The project and who works in it. Without `setup` it is still being read: the rows keep their place. */
const SetupRows = ({ setup, projectName, notes }: { setup?: Setup; projectName?: string; notes: ReadonlyArray<string | undefined> }): JSX.Element => {
  const nav = useNav();
  const unread = <span className="flex h-6 items-center"><Delayed delayMs={FIRST_LOAD_DELAY_MS}><Skeleton className="h-4 w-32" /></Delayed></span>;
  const { project, lead, members } = setup ?? {};
  return (
    <>
      <Rows label="What the chat starts with">
        <Row caption="Project" start={<FolderIcon size={20} aria-hidden />} title={setup ? projectName ?? (project ? projectLabelForPath(project) : "No project") : unread}
          onClick={setup && (() => nav.show({ name: "project" }))} />
        {members ? <MembersRow inChat={members.options.filter(({ checked }) => checked)} />
          : lead ? <Row caption={lead.provider.label} start={<ProviderMark provider={lead.provider.kind} size={20} />}
            title={<>{lead.model}{lead.effort && <span className="ms-2 text-body text-ui-text-2">{lead.effort}</span>}</>} onClick={() => nav.show({ name: "model" })} />
            : <Row caption="Model" start={<span className="size-5" />} title={unread} />}
      </Rows>
      {notes.map((note) => note && <p key={note} role="note" className="pt-2 text-note text-ui-text-2">{note}</p>)}
      {!members && (
        <p role="note" aria-label="How the chat runs" className="flex items-center justify-center gap-2 pt-3 text-caption text-quiet">
          {lead ? <><SlidersHorizontalIcon size={16} aria-hidden className="shrink-0" />{lead.mode}</> : "\u00a0"}
        </p>
      )}
    </>
  );
};

const FACES = 3;

/** The names, two lines of them, after the first three faces and how many more there are. */
const MembersRow = ({ inChat }: { inChat: readonly MemberOption[] }): JSX.Element => {
  const nav = useNav();
  const faces = (
    <span aria-hidden className="-mx-0.5 flex items-center narrow:hidden">
      {inChat.slice(0, FACES).map(({ id, member }) => <span key={id} className="-me-1.5 rounded-full ring-2 ring-ui-panel last:me-0"><Face member={member} /></span>)}
      {inChat.length > FACES && <span className="ms-2.5 text-caption text-quiet">+{inChat.length - FACES}</span>}
    </span>
  );
  return <Row caption="Members" start={faces} title={<span className="line-clamp-2">{inChat.map(({ member }) => member.displayName).join(", ")}</span>} onClick={() => nav.show({ name: "members" })} />;
};
