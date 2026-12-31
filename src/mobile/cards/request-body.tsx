import { ArrowSquareOutIcon } from "@phosphor-icons/react";
import { buttonVariants } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { cn } from "@/lib/utils";
import { signInReturnAddress } from "../../shared/connectorSignIn";
import { TOOL_INPUT_CUT_NOTICE, type ToolPermissionField } from "../../shared/toolPermissionInput";
import { MessageText } from "../chat/message-text";
import type { Draft } from "../data/drafts";
import { LinkedText } from "../documents/linked-text";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import { StatusLine } from "../kit/status";
import type { Card } from "../protocol/cards";
import { proposalOf, type CardText } from "../view/cards";
import { visible } from "../view/visible";
import { Picks } from "./picks";
import { Quote } from "./quote";
import type { ChangeDraft } from "./use-card-draft";

interface RequestBodyProps {
  card: Card;
  text: CardText;
  draft: Draft | undefined;
  onChange: ChangeDraft;
}

/** What a request asks, everything of it to be read before it is answered. */
export const RequestBody = ({ card, text, draft, onChange }: RequestBodyProps): JSX.Element => (
  <>
    {text.note && <p className="text-note whitespace-pre-wrap text-ui-text-2">{text.note}</p>}
    {text.command && <Written {...text.command} copies />}
    {text.fields.map((field, index) => <Written key={index} {...field} />)}
    {text.after && <p className="text-note whitespace-pre-wrap text-ui-text-2 wrap-anywhere"><LinkedText text={text.after} chatId={card.conversationId} asWritten /></p>}
    {text.message && <p className="rounded-ui-8 bg-ui-panel px-3 py-2.5 text-body whitespace-pre-wrap wrap-anywhere"><LinkedText text={text.message} chatId={card.conversationId} asWritten /></p>}
    {card.plan && (
      <>
        {card.plan.isPlan ? <MessageText chatId={card.conversationId} text={visible(card.plan.text)} asWritten /> : <p className="whitespace-pre-wrap wrap-anywhere">{visible(card.plan.text)}</p>}
        <p className="border-t border-ui-border-subtle pt-2.5 text-note text-ui-text-2">{card.plan.question}</p>
      </>
    )}
    {card.proposal ? <Proposal card={card} /> : (card.kind === "choice" || card.questions) && <Picks card={card} draft={draft} onChange={onChange} />}
    {card.signInUrl && <SignIn url={card.signInUrl} returns={card.signInReturnTo !== undefined} landed={draft?.signInUrl ?? ""} onLand={(signInUrl) => onChange({ signInUrl })} />}
    {card.meter && (
      <div className="grid gap-1.5">
        <p className="text-note text-ui-text-2">{card.meter.label}</p>
        <ProgressBar value={card.meter.percentage} />
      </div>
    )}
    {card.keeps && <p className="line-clamp-3 text-note whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{card.keeps.label} {card.keeps.text}</p>}
    {card.chatScopeLabel && (
      <Options many label="For the rest of the chat">
        <Option title={card.chatScopeLabel} checked={draft?.chatScope === true} onSelect={() => onChange({ chatScope: !draft?.chatScope })} />
      </Options>
    )}
  </>
);

/** What a member proposes and its question. Its answers are the sheet's buttons. */
const Proposal = ({ card }: { card: Card }): JSX.Element => {
  const { about, ask } = proposalOf(card)!;
  return (
    <>
      {about && <p className="text-body whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{visible(about)}</p>}
      <h3 className="text-row whitespace-pre-wrap wrap-anywhere">{visible(ask)}</h3>
    </>
  );
};

const Written = ({ name, text, cut, copies }: ToolPermissionField & { copies?: boolean }): JSX.Element => (
  <div>
    {name && <p className="mb-1 text-caption text-quiet">{name}</p>}
    <Quote copies={copies}>{text}</Quote>
    {cut && <p className="mt-1 text-note text-ui-warning">{TOOL_INPUT_CUT_NOTICE}</p>}
  </div>
);

interface SignInProps {
  url: string;
  /** It ends on the member's computer: she brings the address back herself. */
  returns: boolean;
  landed: string;
  onLand: (address: string) => void;
}

const SignIn = ({ url, returns, landed, onLand }: SignInProps): JSX.Element => (
  <>
    {/^https?:\/\//i.test(url)
      ? <a href={url} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: "outline", size: "touch" }), "border-ui-border-strong text-answer active:bg-ui-row-hover")}>Sign in<ArrowSquareOutIcon /></a>
      : <StatusLine tone="danger">Its address cannot be opened here.</StatusLine>}
    {returns && (
      <Field kind="link" label="Address the browser opened after signing in" placeholder="http://localhost:…/callback?code=…" value={landed} onChange={onLand}
        error={landed.trim() && !signInReturnAddress(url, landed) ? "This is not where that sign-in ends. Copy the whole address." : undefined} />
    )}
  </>
);
