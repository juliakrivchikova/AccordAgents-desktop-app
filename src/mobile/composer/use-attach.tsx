import { PaperclipIcon } from "@phosphor-icons/react";
import { useRef, type ChangeEvent } from "react";
import { usePhone } from "../app/nav";
import type { DraftPlace } from "../data/drafts";
import { useStore } from "../data/store";
import { IconButton } from "../kit/button";
import type { PendingFile } from "../queue/entry";
import { noFilesReason, onlyPicturesReason } from "../queue/message";
import { readPicked } from "./picked-files";

/** A picked file waits no longer than this for what the server says about itself. */
const ANSWERS_WITHIN_MS = 2_000;

interface Attach {
  files: readonly PendingFile[];
  isReading: boolean;
  problem?: string;
  onRemove: (file: PendingFile) => void;
  onDismiss: () => void;
  /** The paperclip. */
  button: JSX.Element;
}

/** What she attaches to what she writes in a place: it stays with the draft there. `question`: of a card that asks several, the one it answers. */
export const useAttach = (place: DraftPlace, { question, disabled = false }: { question?: string; disabled?: boolean } = {}): Attach => {
  const { drafts, server, connected } = usePhone();
  const { files = [], isReading = false, problem, attachingTo } = useStore(drafts.all)[place] ?? {};
  const picker = useRef<HTMLInputElement>(null);
  // It reads the draft anew each time: what she picked here lands here, whatever she has done meanwhile.
  const held = (): PendingFile[] => drafts.all.get()[place]?.files ?? [];
  // Unanswered, also for long, the question is put again before the files go up.
  const asked = async (reason: typeof onlyPicturesReason): Promise<string | undefined> => connected.get()
    ? Promise.race([reason(server).catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(resolve, ANSWERS_WITHIN_MS))])
    : undefined;
  const attach = async ({ target }: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = [...target.files ?? []];
    // Or the same file could not be picked a second time.
    target.value = "";
    drafts.change(place, { isReading: true, problem: undefined, attachingTo: question });
    const isMessage = !place.startsWith("card:") && !place.startsWith("edit:");
    const refusal = (isMessage ? undefined : await asked(noFilesReason)) ?? await readPicked(picked, {
      held,
      add: (file) => drafts.change(place, { files: [...held(), { ...file, ...(question ? { for: question } : {}) }] }),
      onlyPictures: async () => isMessage ? asked(onlyPicturesReason) : undefined
    });
    drafts.change(place, { isReading: undefined, problem: refusal });
  };
  const isHere = attachingTo === question;
  return {
    files: files.filter((file) => file.for === question),
    isReading: isReading && isHere,
    problem: isHere ? problem : undefined,
    onRemove: (file) => drafts.change(place, { files: held().filter((other) => other !== file) }),
    onDismiss: () => drafts.change(place, { problem: undefined }),
    button: (
      <>
        <input ref={picker} type="file" multiple hidden onChange={(event) => void attach(event)} />
        <IconButton icon={PaperclipIcon} label="Attach files" className="text-ui-text-2" disabled={disabled || isReading} onClick={() => picker.current!.click()} />
      </>
    )
  };
};
