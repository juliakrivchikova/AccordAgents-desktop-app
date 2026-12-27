import type { ChatAccessConfirmation } from "../../shared/chatAccessModes";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { Button } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { Switch } from "../kit/option";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import type { LeadOption, LeadPart, LeadPick, LeadSetup } from "./lead";

interface ModelSheetProps {
  setup: LeadSetup;
  onPick: (pick: LeadPick) => void;
}

/** The layer "model": what runs the chat, how it asks and where it runs. Each row opens its options in the same sheet. */
export const ModelSheet = ({ setup, onPick }: ModelSheetProps): JSX.Element => {
  const nav = useNav();
  const access = setup.parts.find(({ name }) => name === "access");
  return (
    <Layer name="model">
      {(_layer, over) => {
        const part = setup.parts.find(({ name }) => over?.name === "model-picker" && name === over.id);
        if (part) {
          return <PartSheet part={part} onPick={(option) => {
            if (option.asks) return nav.show({ name: "access-question", id: option.id });
            onPick(option.pick);
            nav.back();
          }} />;
        }
        const asked = access?.options.find(({ id }) => over?.name === "access-question" && id === over.id);
        if (asked?.asks) {
          return <AccessQuestion question={asked.asks} onCancel={nav.back} onConfirm={() => {
            onPick(asked.pick);
            // Past the list the question was asked over.
            nav.back();
            nav.back();
          }} />;
        }
        return <SetupSheet setup={setup} onPick={onPick} />;
      }}
    </Layer>
  );
};

const SetupSheet = ({ setup: { provider, parts, plan }, onPick }: ModelSheetProps): JSX.Element => {
  const nav = useNav();
  const row = ({ name, title, value, note, options }: LeadPart): JSX.Element => (
    <Row key={name} caption={title} title={value} note={note} onClick={options.some(({ chosen, disabled }) => !chosen && !disabled) ? () => nav.show({ name: "model-picker", id: name }) : undefined} />
  );
  const isPlace = ({ name }: LeadPart): boolean => name === "machine";
  return (
    <Sheet title="Model" start={<ProviderMark provider={provider.kind} size={20} />}>
      <Rows label="Model">
        {parts.filter((part) => !isPlace(part)).map(row)}
        {plan && <Switch title={plan.label} on={plan.on} onChange={() => onPick(plan.pick)} />}
        {parts.filter(isPlace).map(row)}
      </Rows>
    </Sheet>
  );
};

const PartSheet = ({ part: { title, note, options }, onPick }: { part: LeadPart; onPick: (option: LeadOption) => void }): JSX.Element => (
  <Sheet title={title}>
    <Rows label={title}>
      {options.map((option) => (
        <Row key={option.id} start={option.mark && <ProviderMark provider={option.mark} size={20} />} title={option.label} note={option.note} selected={option.chosen} disabled={option.disabled}
          onClick={() => onPick(option)} />
      ))}
    </Rows>
    {note && !options.some((option) => option.note === note) && <p className="pt-3 text-note text-ui-text-2">{note}</p>}
  </Sheet>
);

interface AccessQuestionProps {
  question: ChatAccessConfirmation;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The CLI's own question before a mode that never asks, in its words and with its buttons in its order. The first is the one its cursor starts on. */
const AccessQuestion = ({ question: { title, body, confirm, cancel, cancelFirst }, onConfirm, onCancel }: AccessQuestionProps): JSX.Element => {
  const yes = { ...confirm, onClick: onConfirm };
  const no = { ...cancel, onClick: onCancel };
  return (
    <Sheet title={title}>
      <p className="text-body">{body}</p>
      {/* After the warning, not over it: she has read it all when she reaches them. */}
      <div className="grid gap-2 pt-4">
        {(cancelFirst ? [no, yes] : [yes, no]).map(({ label, detail, onClick }, index) => (
          <Button key={label} variant={index === 0 ? "primary" : "outline"} onClick={onClick}>
            <span>{label}{detail && <span className="block text-note">{detail}</span>}</span>
          </Button>
        ))}
      </div>
    </Sheet>
  );
};
