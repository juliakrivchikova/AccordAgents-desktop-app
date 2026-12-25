import { ArrowSquareOutIcon } from "@phosphor-icons/react";
import { buttonVariants } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { cn } from "@/lib/utils";
import { signInReturnAddress } from "../../shared/connectorSignIn";
import { TOOL_INPUT_CUT_NOTICE } from "../../shared/toolPermissionInput";
import type { Draft } from "../data/drafts";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import { StatusLine } from "../kit/status";
import type { Card } from "../protocol/cards";
import type { CardText } from "../view/cards";
import { Picks } from "./picks";
import { Quote } from "./quote";

interface RequestBodyProps {
  card: Card;
  text: CardText;
  draft: Draft | undefined;
  onChange: (change: Partial<Draft>) => void;
}

/** What a request asks, everything of it to be read before it is answered. */
export const RequestBody = ({ card, text, draft, onChange }: RequestBodyProps): JSX.Element => (
  <>
    {text.note && <p className="text-note text-ui-text-2">{text.note}</p>}
    {text.fields.map(({ name, text: words, cut }, index) => (
      <div key={index}>
        {name && <p className="mb-1 text-caption text-quiet">{name}</p>}
        <Quote copies={!name}>{words}</Quote>
        {cut && <p className="mt-1 text-note text-ui-warning">{TOOL_INPUT_CUT_NOTICE}</p>}
      </div>
    ))}
    {text.after && <p className="text-note whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{text.after}</p>}
    {text.message && <p className="rounded-ui-8 bg-ui-panel px-3 py-2.5 text-body whitespace-pre-wrap wrap-anywhere">{text.message}</p>}
    {card.plan && <Plan plan={card.plan} />}
    {(card.kind === "choice" || card.questions) && <Picks card={card} draft={draft} onChange={onChange} />}
    {card.signInUrl && <SignIn url={card.signInUrl} returns={card.signInReturnTo !== undefined} landed={draft?.signInUrl ?? ""} onLand={(signInUrl) => onChange({ signInUrl })} />}
    {card.meter && (
      <div className="grid gap-1.5">
        <p className="text-note text-ui-text-2">{card.meter.label}</p>
        <ProgressBar value={card.meter.percentage} />
      </div>
    )}
    {card.keeps && <p className="text-note text-ui-text-2 wrap-anywhere">{card.keeps.label} {card.keeps.text}</p>}
    {card.chatScopeLabel && (
      <Options many label="For the rest of the chat">
        <Option title={card.chatScopeLabel} checked={draft?.chatScope === true} onSelect={() => onChange({ chatScope: !draft?.chatScope })} />
      </Options>
    )}
  </>
);

/** Claude Code's words around the plan, and the plan. */
const Plan = ({ plan }: { plan: NonNullable<Card["plan"]> }): JSX.Element => (
  <>
    <PlanText>{plan.text}</PlanText>
    <p className="border-t border-ui-border-subtle pt-2.5 text-note text-ui-text-2">{plan.question}</p>
  </>
);

export const PlanText = ({ children }: { children: string }): JSX.Element => <div dir="auto" className="text-body whitespace-pre-wrap wrap-anywhere">{children}</div>;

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
