import { useState, type KeyboardEvent, type ReactNode } from "react";
import { HardDrivesIcon } from "@phosphor-icons/react";
import type { MachineKeyEventView, MachineStartRequestView, MachineStartsLocal, MachineStartsView } from "../../../shared/machineDiskKey";
import {
  MACHINE_COPY_EXPLAINED, MACHINE_EVENT_GOT_IT, MACHINE_REMOVE_DETAIL, MACHINE_REMOVE_OPTION, MACHINE_START_CONFIRM,
  machineClock, machineCopyTitle, machineStartFacts, machineStartTitle
} from "../../../shared/machineStartTexts";
import { cleanIpcError } from "../../lib/ipc-error";
import { MachineRemoveDialog } from "../settings/machine-remove-dialog";
import { ChatApprovalOptions, type ChatApprovalOption } from "./chat-approval-options";
import { chatApprovalKeyboardAction } from "./chat-codex-approval-presentation";
import { machineStartCardCount, useMachineStarts } from "../../app/use-machine-starts";

/** The machines' own dock where a screen has no chat dock (New chat). */
export const ChatMachineStartsDock = (): JSX.Element | null => {
  const view = useMachineStarts();
  if (machineStartCardCount(view) === 0) return null;
  return (
    <div className="chat-awaiting-dock new-chat-machine-dock" role="region" aria-label="Waiting for an answer" data-testid="machine-starts-dock">
      <ChatMachineStartCards view={view} />
    </div>
  );
};

/** The machines' cards in the dock above the composer: a start to confirm
 *  (D1) and a copy that tried to start (D9). */
export const ChatMachineStartCards = (props: { view: MachineStartsView }): JSX.Element => (
  <>
    {props.view.requests.filter((request) => !request.confirmedAt).map((request) => (
      <div key={request.requestId} className="chat-awaiting-dock-item" data-awaiting-kind="machine-start">
        <MachineStartCard request={request} />
      </div>
    ))}
    {props.view.events.map((event) => (
      <div key={event.eventId} className="chat-awaiting-dock-item" data-awaiting-kind="machine-event">
        <MachineCopyCard event={event} />
      </div>
    ))}
  </>
);

const MachineStartCard = (props: { request: MachineStartRequestView & MachineStartsLocal }): JSX.Element => {
  const { request } = props;
  const facts = machineStartFacts(request);
  return (
    <MachineCard
      name={request.machineName} when={machineClock(request.requestedAt)} eyebrow="Machine start"
      title={machineStartTitle(request.machineName)} deviceId={request.deviceId} online={request.online === true} testId="machine-start-card"
      firstOption={MACHINE_START_CONFIRM}
      onFirst={() => window.consensus.confirmMachineStart(request.requestId, request.startHash)}
      facts={[
        <>{facts.requested}{facts.newNetwork !== undefined && <> · <strong>a new network</strong>{facts.newNetwork ? ` ${facts.newNetwork}` : ""}</>}</>,
        ...(facts.lastSeen ? [facts.lastSeen] : []),
        facts.explained
      ]}
    />
  );
};

const MachineCopyCard = (props: { event: MachineKeyEventView & MachineStartsLocal }): JSX.Element => {
  const { event } = props;
  return (
    <MachineCard
      name={event.machineName} when={machineClock(event.at)} eyebrow="Machine"
      title={machineCopyTitle(event.machineName)} deviceId={event.deviceId} online={event.online === true} testId="machine-copy-card"
      firstOption={MACHINE_EVENT_GOT_IT}
      onFirst={() => window.consensus.dismissMachineKeyEvent(event.eventId)}
      facts={[`${machineClock(event.at)} from ${event.address}`, MACHINE_COPY_EXPLAINED]}
    />
  );
};

/** As an approval card draws it (chat-app-tool-approval-card): the machine's
 *  mark, who, what, the two answers and Submit. «Remove machine…» asks first. */
const MachineCard = (props: {
  name: string; when: string; eyebrow: string; title: string; facts: ReactNode[]; deviceId: string; online: boolean; testId: string;
  firstOption: string; onFirst: () => Promise<unknown>;
}): JSX.Element => {
  const [selected, setSelected] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const options: ChatApprovalOption[] = [
    { key: "first", label: props.firstOption, approve: true },
    { key: "remove", label: MACHINE_REMOVE_OPTION, detail: MACHINE_REMOVE_DETAIL, approve: false }
  ];
  const submit = async (): Promise<void> => {
    if (selected === 1) {
      setRemoving(true);
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await props.onFirst();
    } catch (failure) {
      setError(cleanIpcError(failure));
    } finally {
      setSubmitting(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const action = chatApprovalKeyboardAction(event.key, selected, options.length);
    if (!action) return;
    event.preventDefault();
    if (action.type === "select") setSelected(action.index);
    else void submit();
  };
  return (
    <section className="chat-app-tool-approval-card is-pending" aria-label={props.title} data-testid={props.testId}>
      <span className="message-avatar chat-app-tool-approval-avatar chat-machine-mark" aria-hidden><HardDrivesIcon size={16} /></span>
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          <strong>{props.name}</strong>
          <span className="message-provider">Remote VM</span>
          <span className="message-when">{props.when}</span>
        </div>
        <div className="chat-app-tool-approval-panel">
          <div className="chat-app-tool-approval-eyebrow">{props.eyebrow}</div>
          <h3>{props.title}</h3>
          {props.facts.map((fact, index) => <p key={index} className="chat-machine-fact">{fact}</p>)}
          <ChatApprovalOptions options={options} selectedIndex={selected} submitting={submitting} appText={(text) => text}
            onSkip={() => undefined} onSelect={setSelected} onKeyDown={onKeyDown} onSubmit={() => void submit()} />
          {error && <p className="inline-error" role="alert">{error}</p>}
        </div>
      </div>
      <MachineRemoveDialog open={removing} name={props.name} encrypted online={props.online} testId={`${props.testId}-remove`}
        remove={() => window.consensus.removeMachineByDevice(props.deviceId)} onClose={() => setRemoving(false)} />
    </section>
  );
};
