import { FileIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { base64ToBytes } from "../../shared/hubDeviceClient";
import { useNav, usePhone } from "../app/nav";
import type { Picture } from "../data/pictures";
import { useStore } from "../data/store";
import type { Attachment } from "../protocol/timeline";
import type { PendingFile } from "../queue/entry";
import type { Row } from "../view/rows";
import { MessageLayer } from "./message-layer";
import { FullPicture } from "./message-picture";

interface FilesProps {
  /** The message they are of. */
  row: Row;
  chatId: string;
  files: readonly Attachment[];
}

interface FileProps {
  file: Attachment;
  chatId: string;
  messageId: string;
  /** Which of the message's files it is. The server's copy of a message she sent names them anew, in the same order. */
  place: number;
  /** Its content, while the message that carries it is on its way. */
  sent?: PendingFile;
}

/** The pictures and files of a message. */
export const MessageFiles = ({ row, chatId, files }: FilesProps): JSX.Element => {
  const parts = files.map((file): FileProps => {
    const place = row.attachments?.indexOf(file) ?? 0;
    return { file, chatId, messageId: row.id, place, sent: row.sending?.payload.attachments?.[place] };
  });
  const pictures = parts.filter(({ file }) => file.kind !== "file");
  const others = parts.filter(({ file }) => file.kind === "file");
  return (
    <>
      {pictures.length > 0 && <div className="flex flex-wrap items-start gap-2">{pictures.map((part) => <MessagePicture key={part.place} isAlone={pictures.length === 1} {...part} />)}</div>}
      {others.map((part) => <FileChip key={part.place} {...part} />)}
    </>
  );
};

/** In steps of the spacing: the height of a picture alone, and of one among others. */
const HEIGHT = { alone: 60, among: 28 };
/** What a very long one is cut to; all of it is on the full screen. */
const LONGEST = 2.5;

const PROBLEMS = {
  "too-large": "Too large for the phone (open on desktop)",
  unavailable: "Image unavailable",
  "not-read": "Image unavailable"
} as const;

/** It keeps its place from the start: nothing below it moves when it comes. A small one is not blown up. */
const MessagePicture = ({ isAlone, ...part }: FileProps & { isAlone: boolean }): JSX.Element => {
  const { file: { filename, width, height }, messageId, place } = part;
  const nav = useNav();
  const frame = useRef<HTMLButtonElement>(null);
  const picture = usePicture(part, frame);
  const [broken, setBroken] = useState<string>();
  const url = picture && "url" in picture && picture.url !== broken ? picture.url : undefined;
  const problem = picture && ("problem" in picture ? picture.problem : url ? undefined : "unavailable");
  const own = width && height ? width / height : 4 / 3;
  const ratio = Math.min(LONGEST, Math.max(1 / LONGEST, own));
  const id = `${messageId} ${place}`;
  return (
    <>
      <button ref={frame} type="button" disabled={!url} aria-label={`Open ${filename}`} onClick={() => nav.show({ name: "picture", id })}
        className="flex min-h-11 min-w-11 max-w-full items-center justify-center overflow-hidden rounded-ui-8 bg-ui-muted text-caption text-ui-text-2"
        style={{ aspectRatio: ratio, width: `min(var(--spacing) * ${ratio * (isAlone ? HEIGHT.alone : HEIGHT.among)}, ${width ? `${width}px` : "100%"})` }}>
        {url ? <img src={url} alt={filename} onError={() => setBroken(url)} className={cn("size-full", ratio === own ? "object-scale-down" : "object-cover")} />
          : problem ? <span className="p-2">{PROBLEMS[problem]}</span> : <Spinner label="Loading picture" />}
      </button>
      {url && <MessageLayer name="picture" id={id}><FullPicture url={url} name={filename} /></MessageLayer>}
    </>
  );
};

/** How far below or above the screen it is read already. */
const NEAR = "600px";

/** One she has just sent is on this phone, and stays when the server has it; any other is read when it comes near the screen. */
const usePicture = ({ file: { id }, chatId, messageId, place, sent }: FileProps, frame: RefObject<Element>): Picture | undefined => {
  const { pictures } = usePhone();
  const ownId = `${messageId} ${place}`;
  const mine = useMemo(() => sent && { url: `data:${sent.mimeType};base64,${sent.dataBase64}` }, [sent]);
  const own = useStore(pictures.held, (held) => held[ownId]);
  const read = useStore(pictures.held, (held) => held[id]);
  const isHere = own !== undefined || mine !== undefined;
  useEffect(() => { if (mine) pictures.keep(ownId, mine.url); }, [pictures, ownId, mine]);
  useEffect(() => {
    if (isHere) return;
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
  }, [pictures, chatId, messageId, id, isHere, frame]);
  return mine ?? own ?? read;
};

/** "1.2 MB", "34 KB". */
const sizeOf = (bytes: number): string => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;

const save = (name: string, mimeType: string, dataBase64: string): void => {
  const url = URL.createObjectURL(new Blob([new Uint8Array(base64ToBytes(dataBase64))], { type: mimeType }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  // The download reads it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

/** A tap downloads it. What went wrong stands on it, and the next tap tries again. */
const FileChip = ({ file, chatId, messageId, sent }: FileProps): JSX.Element => {
  const { server } = usePhone();
  const [state, setState] = useState<"reading" | "unavailable" | "too-large">();
  const download = async (): Promise<void> => {
    setState("reading");
    try {
      const answer = sent ?? await server.attachment(chatId, messageId, file.id);
      if ("dataBase64" in answer) save(file.filename, file.mimeType, answer.dataBase64);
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
          {state === "unavailable" ? "File unavailable" : state === "too-large" ? PROBLEMS["too-large"] : sizeOf(file.sizeBytes)}
        </span>
      </span>
    </button>
  );
};
