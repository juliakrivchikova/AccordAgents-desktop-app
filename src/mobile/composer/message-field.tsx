import { ArrowRightIcon, ArrowUpIcon, AtIcon, PaperclipIcon } from "@phosphor-icons/react";
import { useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { usePhone } from "../app/nav";
import type { Draft, DraftPlace } from "../data/drafts";
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { StatusLine } from "../kit/status";
import type { Member } from "../protocol/chats";
import type { PendingFile } from "../queue/entry";
import { onlyPicturesReason } from "../queue/message";
import { FileTray } from "./file-tray";
import { readPicked } from "./picked-files";
import { optionId, SuggestionMenu } from "./suggestion-menu";
import type { Suggestion } from "./suggestions";
import { useSuggestions, type AskCommands } from "./use-suggestions";

interface MessageFieldProps {
  /** Whose draft it holds: words and files stay there until they are sent. */
  place: DraftPlace;
  label: string;
  /** What its button says ("Start chat"). Without it the button is an arrow. */
  action?: string;
  /** Who can be named with "@". */
  members?: readonly Member[];
  /** What "/" offers. */
  commands?: AskCommands;
  /** Why it cannot be sent now, said under the field. "" where the screen says it itself. */
  blocked?: string;
  /** She came here to write: the field takes the cursor. */
  autoFocus?: boolean;
  /** Beside Send, and in its place while there is nothing to send: Stop. */
  tools?: ReactNode;
  /** The draft is the caller's to clear, once what it holds is kept elsewhere. */
  onSend: () => void;
}

/** The same letters in the same width: the text and what stands behind it to hold its height. */
const LETTERS = "px-1 py-2.5 text-body whitespace-pre-wrap wrap-anywhere";

/** Where less than 120 would be left to type beside the buttons, in the letters she has set. */
const OWN_LINE_WHEN_NARROW = "[@container_(width<calc(132px_+_7.5em))]:-order-1 [@container_(width<calc(132px_+_7.5em))]:basis-full [@container_(width<calc(132px_+_7.5em))]:mx-2";

/** The words go where a finger or a key would have put them, so all that follows a letter follows them. */
const write = (field: HTMLTextAreaElement, words: string, start: number, end: number): void => {
  field.focus();
  field.setRangeText(words, start, end, "end");
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
};

export const hasContent = ({ text = "", files = [] }: Draft): boolean => text.trim() !== "" || files.length > 0;

/** The one growing field of a chat, a thread, a session and a new chat, with its tray of files. */
export const MessageField = ({ place, label, action, members, commands, blocked, autoFocus, tools, onSend }: MessageFieldProps): JSX.Element => {
  const { drafts, server, connected } = usePhone();
  const draft = useStore(drafts.all)[place] ?? {};
  const { text = "", files = [] } = draft;
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [isReading, setIsReading] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const menuId = useId();

  const pick = ({ words, skill }: Suggestion, start: number, end: number): void => {
    // One space is enough between it and what follows.
    write(field.current!, words, start, words.endsWith(" ") && text[end] === " " ? end + 1 : end);
    if (skill) drafts.change(place, { skills: [...(draft.skills ?? []).filter(({ skillId }) => skillId !== skill.skillId), skill] });
  };
  const { menu, onKeyDown, setCaret } = useSuggestions({ text, members, commands, connected, onPick: pick });

  const listed = menu?.notice ? undefined : menu;

  // It reads the draft anew each time: what she picked here lands here, whatever she has done meanwhile.
  const held = (): PendingFile[] => drafts.all.get()[place]?.files ?? [];
  const attach = async ({ target }: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = [...target.files ?? []];
    // Or the same file could not be picked a second time.
    target.value = "";
    setRefusal(undefined);
    setIsReading(true);
    setRefusal(await readPicked(picked, {
      held,
      add: (file) => drafts.change(place, { files: [...held(), file] }),
      // Unanswered, the question is put again before the files go up.
      onlyPictures: async () => connected.get() ? onlyPicturesReason(server).catch(() => undefined) : undefined
    }));
    setIsReading(false);
  };
  const mention = (): void => {
    const { value, selectionStart, selectionEnd } = field.current!;
    write(field.current!, /\S$/.test(value.slice(0, selectionStart)) ? " @" : "@", selectionStart, selectionEnd);
  };
  const send = (): void => {
    setRefusal(undefined);
    onSend();
  };

  const isEmpty = !isReading && !hasContent(draft);
  const canSend = !isReading && hasContent(draft) && blocked === undefined;
  return (
    <div>
      {refusal && <div className="pb-2"><StatusLine tone="danger" action={{ label: "Dismiss", onClick: () => setRefusal(undefined) }}><span className="whitespace-pre-line">{refusal}</span></StatusLine></div>}
      <div className="relative">
        {menu && <SuggestionMenu id={menuId} {...menu} />}
        <div className="@container rounded-ui-12 border border-ui-border-strong bg-ui-bg p-1 text-body shadow-ui-sm">
          {(files.length > 0 || isReading) && <FileTray files={files} reading={isReading} onRemove={(file) => drafts.change(place, { files: held().filter((other) => other !== file) })} />}
          <div className="flex flex-wrap items-end">
            <input ref={picker} type="file" multiple hidden onChange={(event) => void attach(event)} />
            <IconButton icon={PaperclipIcon} label="Attach files" disabled={isReading} onClick={() => picker.current!.click()} />
            {members && <IconButton icon={AtIcon} label="Mention a member" onClick={mention} />}
            <div className={cn("relative min-w-0 flex-1", action ? "-order-1 basis-full mx-2" : OWN_LINE_WHEN_NARROW)}>
              {/* Safari before 26.2 has no field-sizing. iOS sets a field's own text 3 px further in at each side. */}
              <div aria-hidden className={cn(LETTERS, "invisible max-h-[clamp(calc(1lh_+_20px),32cqh,160px)] overflow-hidden supports-[-webkit-touch-callout:none]:px-1.75")}>{`${text || label}\n`}</div>
              <textarea ref={field} dir="auto" autoComplete="off" aria-label={label} placeholder={label} value={text} autoFocus={autoFocus}
                aria-autocomplete={members || commands ? "list" : undefined} aria-controls={listed && menuId} aria-activedescendant={listed && optionId(menuId, listed.index)}
                className={cn(LETTERS, "absolute inset-0 size-full touch-pan-y resize-none overscroll-contain caret-ui-link outline-none! placeholder:text-quiet")}
                onChange={({ target }) => {
                  drafts.change(place, { text: target.value });
                  setCaret(target.selectionStart);
                }}
                onSelect={({ currentTarget: { selectionStart, selectionEnd } }) => setCaret(selectionStart === selectionEnd ? selectionStart : undefined)}
                onBlur={() => setCaret(undefined)}
                onKeyDown={onKeyDown} />
            </div>
            <div className="ms-auto flex items-end">
              {tools}
              {action ? <Button variant="primary" disabled={!canSend} onClick={send}>{action}<ArrowRightIcon /></Button>
                : (!tools || !isEmpty) && <IconButton variant="primary" icon={ArrowUpIcon} label="Send message" className="rounded-full" disabled={!canSend} onClick={send} />}
            </div>
          </div>
        </div>
      </div>
      {blocked && <div className="pt-1"><StatusLine>{blocked}</StatusLine></div>}
    </div>
  );
};
