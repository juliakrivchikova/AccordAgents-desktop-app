import { BrainIcon, FileTextIcon, GlobeIcon, PencilSimpleIcon, PulseIcon, TerminalIcon, WarningIcon, WrenchIcon, type Icon } from "@phosphor-icons/react";
import { memo, useMemo } from "react";
import { cn } from "@/lib/utils";
import type { PhoneActivityRow } from "../../shared/sessionsActivity";
import { usePhone } from "../app/nav";
import { CardRow } from "../cards/card-row";
import { useStore } from "../data/store";
import { Disclosure } from "../kit/disclosure";
import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";
import { piecesOf, type TurnPiece } from "../view/turn";
import { MessageFiles } from "./message-files";
import { MessageText } from "./message-text";

interface StepsProps {
  row: Row;
  chat: Chat;
}

/** What a member did in this turn, in the order it came: its steps, folded between its words, its posts and what it asked. While it runs its words so far are among them; the answer of one that ended is not. */
export const Steps = ({ row, chat }: StepsProps): JSX.Element => {
  const pieces = useMemo(() => piecesOf(row), [row]);
  return <>{pieces.map((piece) => <Piece key={piece.key} piece={piece} row={row} chat={chat} />)}</>;
};

const Piece = ({ piece, row, chat }: StepsProps & { piece: TurnPiece }): JSX.Element => {
  switch (piece.is) {
    case "words":
      return (
        <>
          <MessageText chatId={chat.id} text={piece.text} />
          {piece.fileIds && <MessageFiles row={row} chatId={chat.id} files={row.attachments?.filter(({ id }) => piece.fileIds?.includes(id)) ?? []} />}
        </>
      );
    case "steps":
      return <Run run={piece} id={`${row.id} ${piece.key}`} />;
    case "notice":
      return <Step step={piece.row} />;
    case "card":
      return <CardRow row={row} chat={chat} cardId={piece.cardId} />;
    case "omitted":
      return <p className="text-caption text-quiet">{piece.texts === 1 ? "1 earlier text left out" : `${piece.texts} earlier texts left out`}</p>;
  }
};

/** Steps between two texts: one line that opens to them. The last ones of a running turn are named by the step it is at. */
const Run = memo(({ run: { label, rows, earlier, current }, id }: { run: Extract<TurnPiece, { is: "steps" }>; id: string }): JSX.Element => {
  const { folds } = usePhone();
  const open = useStore(folds.opened, (opened) => opened[id] === true);
  // An old run of a long turn comes as a number, a short one says all in its name: there is nothing to open.
  if (rows.every(({ text }) => text === label)) return <p className="text-label text-ui-text-2">{label}</p>;
  return (
    <div className="-my-1.5">
      <Disclosure still className="w-fit max-w-full" open={open} onToggle={() => folds.toggle(id)} label={current && !open ? <Named step={current} /> : label}>
        <ol className="mb-1.5 ms-2 border-s-2 border-ui-border ps-3">
          {earlier > 0 && <li className="py-1 text-caption text-quiet">{earlier === 1 ? "1 earlier step" : `${earlier} earlier steps`}</li>}
          {rows.map((step, index) => <li key={index} className="py-1"><Step step={step} /></li>)}
        </ol>
      </Disclosure>
    </div>
  );
});
Run.displayName = "Run";

const ICONS: Record<PhoneActivityRow["kind"], Icon> = {
  thinking: BrainIcon,
  web: GlobeIcon,
  shell: TerminalIcon,
  read: FileTextIcon,
  edit: PencilSimpleIcon,
  tool: WrenchIcon,
  status: PulseIcon,
  warning: WarningIcon
};

const Named = ({ step: { kind, text } }: { step: PhoneActivityRow }): JSX.Element => {
  const Mark = ICONS[kind];
  return <><Mark size={16} aria-hidden className="shrink-0" /><span dir="auto" className="truncate">{text}</span></>;
};

/** Several steps of a kind are one line that says so itself, without a mark. */
const Step = ({ step: { kind, text, folded } }: { step: PhoneActivityRow }): JSX.Element => {
  const Mark = ICONS[kind];
  return (
    <p className={cn("flex items-start gap-2 text-note", kind === "warning" ? "text-ui-warning" : "text-ui-text-2")}>
      {!folded && <span className="flex h-lh items-center"><Mark size={16} aria-hidden /></span>}
      <span dir="auto" className="min-w-0">{text}</span>
    </p>
  );
};
