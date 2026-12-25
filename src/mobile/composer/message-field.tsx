import { ArrowRightIcon, ArrowUpIcon, AtIcon, PaperclipIcon } from "@phosphor-icons/react";
import { useId, useRef, type ChangeEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { usePhone } from "../app/nav";
import type { Draft, DraftPlace } from "../data/drafts";
import { useStore } from "../data/store";
import { Button, IconButton } from "../kit/button";
import { GrowingText } from "../kit/field";
import type { Member } from "../protocol/chats";
import type { PendingFile } from "../queue/entry";
import { onlyPicturesReason } from "../queue/message";
import { readPicked } from "./picked-files";
import { optionId, SuggestionMenu } from "./suggestion-menu";
import type { Suggestion } from "./suggestions";
import { Tray } from "./tray";
import { useSuggestions, type Commands } from "./use-suggestions";

interface MessageFieldProps {
  /** Whose draft it holds: words and files stay there until they are sent, and `problem` says there what went wrong. */
  place: DraftPlace;
  /** The chat it writes to, once there is one. */
  chatId?: string;
  label: string;
  /** What its button says ("Start chat"). Without it the button is an arrow. */
  action?: string;
  /** Who can be named with "@". */
  members?: readonly Member[];
  /** What "/" offers. */
  commands?: Commands;
  /** Why it cannot be sent as it stands, said over the words. "" where the screen says it itself. */
  blocked?: string;
  /** She came here to write: the field takes the cursor. */
  autoFocus?: boolean;
  /** Beside Send, and in its place while there is nothing to send. */
  stop?: ReactNode;
  /** The draft is the caller's to clear, once what it holds is kept elsewhere. */
  onSend: () => void;
}

/** A picked file waits no longer than this for what the server says about itself. */
const ANSWERS_WITHIN_MS = 2_000;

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
export const MessageField = ({ place, chatId, label, action, members, commands, blocked, autoFocus, stop, onSend }: MessageFieldProps): JSX.Element => {
  const { drafts, server, connected } = usePhone();
  const draft = useStore(drafts.all)[place] ?? {};
  const { text = "", files = [], isReading = false, problem } = draft;
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const menuId = useId();

  const pick = ({ words, skill }: Suggestion, start: number, end: number): void => {
    // One space is enough between it and what follows.
    write(field.current!, words, start, words.endsWith(" ") && text[end] === " " ? end + 1 : end);
    if (skill) drafts.change(place, { skills: [...(draft.skills ?? []).filter(({ skillId }) => skillId !== skill.skillId), skill] });
  };
  const { menu, onKeyDown, setCaret } = useSuggestions({ field, text, members, commands, connected, onPick: pick });

  const listed = menu?.notice ? undefined : menu;

  // It reads the draft anew each time: what she picked here lands here, whatever she has done meanwhile.
  const held = (): PendingFile[] => drafts.all.get()[place]?.files ?? [];
  const attach = async ({ target }: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = [...target.files ?? []];
    // Or the same file could not be picked a second time.
    target.value = "";
    drafts.change(place, { isReading: true, problem: undefined });
    const refusal = await readPicked(picked, {
      held,
      add: (file) => drafts.change(place, { files: [...held(), file] }),
      // Unanswered, also for long, the question is put again before the files go up.
      onlyPictures: async () => connected.get()
        ? Promise.race([onlyPicturesReason(server).catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(resolve, ANSWERS_WITHIN_MS))])
        : undefined
    });
    drafts.change(place, { isReading: undefined, problem: refusal });
  };
  const mention = (): void => {
    const { value, selectionStart, selectionEnd } = field.current!;
    write(field.current!, /\S$/.test(value.slice(0, selectionStart)) ? " @" : "@", selectionStart, selectionEnd);
  };

  const isWritten = hasContent(draft);
  const canSend = isWritten && !isReading && blocked === undefined;
  return (
    <div className="relative">
      {menu && <SuggestionMenu id={menuId} chatId={chatId} {...menu} />}
      <div className="@container rounded-ui-12 border border-ui-border-strong bg-ui-bg p-1 text-body shadow-ui-sm">
        {/* In a low room the menu needs its height, but never that of a refusal. */}
        <Tray className={menu && !problem ? "compact:hidden" : undefined} problem={problem} onDismiss={() => drafts.change(place, { problem: undefined })} blocked={isWritten ? blocked : undefined}
          files={files} isReading={isReading} onRemove={(file) => drafts.change(place, { files: held().filter((other) => other !== file) })} />
        <div className="flex flex-wrap items-end">
          <input ref={picker} type="file" multiple hidden onChange={(event) => void attach(event)} />
          <IconButton icon={PaperclipIcon} label="Attach files" className="text-ui-text-2" disabled={isReading} onClick={() => picker.current!.click()} />
          {members && <IconButton icon={AtIcon} label="Mention a member" className="text-ui-text-2" onClick={mention} />}
          <div className={cn("min-w-0 flex-1", action ? "-order-1 basis-full mx-2" : OWN_LINE_WHEN_NARROW)}>
            <GrowingText ref={field} autoComplete="off" aria-label={label} placeholder={label} value={text} autoFocus={autoFocus}
              aria-autocomplete={members || commands ? "list" : undefined} aria-controls={listed && menuId} aria-activedescendant={listed && optionId(menuId, listed.index)}
              className="max-h-[clamp(calc(1lh_+_20px),32cqh,160px)] touch-pan-y overscroll-contain px-1 py-2.5 outline-none!"
              onChange={({ target }) => {
                drafts.change(place, { text: target.value });
                setCaret(target.selectionStart);
              }}
              onBlur={() => setCaret(undefined)}
              onKeyDown={onKeyDown} />
          </div>
          <div className="ms-auto flex items-end">
            {stop}
            {action ? <Button variant="primary" disabled={!canSend} onClick={onSend}>{action}<ArrowRightIcon /></Button>
              : (!stop || isWritten || isReading) && <IconButton variant="primary" icon={ArrowUpIcon} label="Send message" className="rounded-full" disabled={!canSend} onClick={onSend} />}
          </div>
        </div>
      </div>
    </div>
  );
};
