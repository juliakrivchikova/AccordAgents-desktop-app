import { FileIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { base64ToBytes } from "../../shared/hubDeviceClient";
import { useNav, usePhone } from "../app/nav";
import type { Picture } from "../data/pictures";
import { useStore } from "../data/store";
import { saveFile } from "../kit/save-file";
import type { Attachment } from "../protocol/timeline";
import type { PendingFile } from "../queue/entry";
import { sizeWords } from "../view/file-size";
import type { Row } from "../view/rows";
import { MessageLayer } from "./message-layer";
import { FullPicture } from "./message-picture";

interface FilesProps {
  /** The message they are of. */
  row: Row;
  chatId: string;
  files: readonly Attachment[];
}

type KeptFile = Pick<Attachment, "id" | "filename" | "mimeType" | "sizeBytes" | "width" | "height">;

interface FileProps {
  file: KeptFile;
  chatId: string;
  /** None: it is a document's. */
  messageId?: string;
  /** Its content, while the message that carries it is on its way. */
  sent?: PendingFile;
}

/** The pictures and files of a message. */
export const MessageFiles = ({ row, chatId, files }: FilesProps): JSX.Element => {
  const parts = files.map((file): FileProps => {
    return { file, chatId, messageId: row.id, sent: row.sending?.payload.attachments?.[row.attachments?.indexOf(file) ?? 0] };
  });
  const isFile = ({ file }: FileProps): boolean => (file as Attachment).kind === "file";
  return <FileParts pictures={parts.filter((part) => !isFile(part))} others={parts.filter(isFile)} />;
};

export const FileParts = ({ pictures, others }: { pictures: readonly FileProps[]; others: readonly FileProps[] }): JSX.Element => (
  <>
    {pictures.length > 0 && <div className="flex flex-wrap items-start gap-2">{pictures.map((part) => <FilePicture key={part.file.id} place={pictures.length === 1 ? "alone" : "among"} {...part} />)}</div>}
    {others.map((part) => <FileChip key={part.file.id} {...part} />)}
  </>
);

/** In steps of the spacing: the height of a picture alone, of one among others, of one in a document's text, and of an option of a question. */
const HEIGHT = { alone: 60, among: 28, text: 100, option: 100 };
/** What a very long one is cut to; all of it is on the full screen, in a document's text and as an option. */
const LONGEST = 2.5;

const PROBLEMS = {
  "too-large": "Too large for the phone (open on desktop)",
  unavailable: "Image unavailable",
  "not-read": "Image unavailable"
} as const;

interface PictureProps extends Omit<FileProps, "file"> {
  file: Pick<KeptFile, "id" | "filename" | "width" | "height">;
  place: keyof typeof HEIGHT;
  /** It stands for the name of what this comment is on: one that cannot be shown says the name. */
  commentId?: string;
  /** What a tap opens instead of the picture alone; `of` is what it is in, for one file may stand in several places. */
  large?: { of: string; view: ReactNode };
}

/** It keeps its place from the start: nothing below it moves when it comes. A small one is not blown up. */
export const FilePicture = ({ place, commentId, large, ...part }: PictureProps): JSX.Element => {
  const { file: { filename, width, height }, messageId } = part;
  const nav = useNav();
  const frame = useRef<HTMLButtonElement>(null);
  const picture = usePicture(part, frame);
  const [broken, setBroken] = useState<string>();
  const url = picture && "url" in picture && picture.url !== broken ? picture.url : undefined;
  const problem = picture && ("problem" in picture ? picture.problem : url ? undefined : "unavailable");
  const own = width && height ? width / height : 4 / 3;
  // A name takes the room of one whose size is not known: a tall picture's is too narrow for it.
  const isNamed = commentId && problem;
  const isWhole = place === "text" || place === "option";
  const ratio = isWhole ? own : Math.min(LONGEST, Math.max(isNamed ? 4 / 3 : 1 / LONGEST, own));
  const id = `${commentId ?? messageId ?? large?.of ?? "document"} ${part.file.id}`;
  return (
    <>
      <button ref={frame} type="button" disabled={!url} aria-label={`Open ${filename}`} onClick={() => nav.show({ name: "picture", id })}
        className={cn("min-h-11 min-w-11 max-w-full items-center justify-center overflow-hidden rounded-ui-8 text-caption text-ui-text-2", place === "text" ? "inline-flex align-middle" : "flex", place === "option" && "rounded-ui-6 border border-ui-border", !(url && isWhole) && "bg-ui-muted")}
        style={{ aspectRatio: ratio, width: `min(var(--spacing) * ${ratio * HEIGHT[place]}, ${width && !isNamed ? `${width}px` : "100%"})` }}>
        {url ? <img src={url} alt={filename} onError={() => setBroken(url)} className={cn("size-full", ratio === own && place !== "option" ? "object-scale-down" : "object-cover")} />
          : problem ? <span className="m-2 line-clamp-5 wrap-anywhere">{isNamed ? filename : PROBLEMS[problem]}</span> : <Spinner label="Loading picture" />}
      </button>
      {url && <MessageLayer name="picture" id={id}>{large?.view ?? <FullPicture url={url} name={filename} />}</MessageLayer>}
    </>
  );
};

/** How far below or above the screen it is read already. */
const NEAR = "600px";

/** One she has just sent is on this phone, and stays when the server has it; any other is read when it comes near the screen. */
const usePicture = ({ file: { id }, chatId, messageId, sent }: Omit<PictureProps, "place" | "large">, frame: RefObject<Element>): Picture | undefined => {
  const { pictures } = usePhone();
  const mine = useMemo(() => sent && { url: `data:${sent.mimeType};base64,${sent.dataBase64}` }, [sent]);
  const held = useStore(pictures.held, (all) => all[id]);
  const isMine = mine !== undefined;
  useEffect(() => { if (mine) pictures.keep(id, mine.url); }, [pictures, id, mine]);
  useEffect(() => {
    if (isMine) return;
    let stop: (() => void) | undefined;
    const sight = new IntersectionObserver(([entry]) => {
      stop?.();
      stop = entry?.isIntersecting ? pictures.follow({ chatId, messageId, id }) : undefined;
    }, { rootMargin: NEAR });
    sight.observe(frame.current!);
    return () => {
      sight.disconnect();
      stop?.();
    };
  }, [pictures, chatId, messageId, id, isMine, frame]);
  return mine ?? held;
};

/** A tap downloads it. What went wrong stands on it, and the next tap tries again. */
const FileChip = ({ file, chatId, messageId, sent }: FileProps): JSX.Element => {
  const { server } = usePhone();
  const [state, setState] = useState<"reading" | "unavailable" | "too-large">();
  const download = async (): Promise<void> => {
    setState("reading");
    try {
      const answer = sent ?? await server.attachment(chatId, messageId, file.id);
      if ("dataBase64" in answer) saveFile(new File([base64ToBytes(answer.dataBase64)], file.filename, { type: file.mimeType }));
      setState("reason" in answer ? answer.reason : undefined);
    } catch {
      setState("unavailable");
    }
  };
  return (
    <button type="button" disabled={state === "reading"} onClick={() => void download()} aria-label={`Download ${file.filename}`}
      className="flex min-h-11 w-fit max-w-full items-center gap-2 rounded-ui-8 border border-ui-border bg-ui-panel px-3 py-1.5 text-start text-note text-ui-text active:bg-ui-row-active">
      <span className="flex size-5 shrink-0 items-center justify-center">{state === "reading" ? <Spinner size={16} label="Downloading" /> : <FileIcon size={20} aria-hidden className="text-ui-text-2" />}</span>
      <span className="min-w-0">
        <span dir="auto" className="block truncate">{file.filename}</span>
        <span role="status" className="block text-caption text-quiet">
          {state === "unavailable" ? "File unavailable" : state === "too-large" ? PROBLEMS["too-large"] : sizeWords(file.sizeBytes)}
        </span>
      </span>
    </button>
  );
};
