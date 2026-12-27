import { CHAT_FILE_MAX_ATTACHMENTS, inferChatAttachmentMimeType, isRasterChatImageMimeType } from "../../shared/chatAttachments";
import { base64Bytes } from "../../shared/sessionSnapshot";
import type { PendingFile } from "../queue/entry";

const MB = 1024 * 1024;
const MAX_BYTES = 4 * MB;
/** All of a message goes to her server in one request. */
const MAX_TOGETHER = 8 * MB;
/** Unpacked in memory it is many times larger, and iOS closes a page that takes too much. */
const MAX_PICTURE_BYTES = 12 * MB;
/** The models make anything larger smaller before they look at it. */
const MAX_EDGE_PX = 2576;
const JPEG_QUALITY = 0.9;

type Held = readonly Pick<PendingFile, "dataBase64">[];

/** Why one more file of this size does not go with those already picked. */
export const refusalOf = (bytes: number, held: Held): string | undefined => {
  if (held.length >= CHAT_FILE_MAX_ATTACHMENTS) return `A message takes up to ${CHAT_FILE_MAX_ATTACHMENTS} files.`;
  if (bytes > MAX_BYTES) return `A file can have up to ${MAX_BYTES / MB} MB.`;
  if (held.reduce((sum, file) => sum + base64Bytes(file.dataBase64), bytes) > MAX_TOGETHER) return `The files of a message can have up to ${MAX_TOGETHER / MB} MB together.`;
  return undefined;
};

const dataUrlOf = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const base64Of = async (blob: Blob): Promise<string> => (await dataUrlOf(blob)).split(",")[1] ?? "";

/** Drawn anew: the right way up, since models read no EXIF, and no larger than they can use. Only a JPEG stays one, PNG keeps sharp text and what is transparent. */
const drawnPicture = async (file: File, sourceType: string): Promise<PendingFile> => {
  const picture = new Image();
  // The page's policy shows no picture by a `blob:` address.
  picture.src = await dataUrlOf(file);
  await picture.decode();
  const scale = Math.min(1, MAX_EDGE_PX / Math.max(picture.naturalWidth, picture.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const [mimeType, extension] = sourceType === "image/jpeg" ? ["image/jpeg", "jpg"] : ["image/png", "png"];
  const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mimeType, JPEG_QUALITY));
  if (!drawn) throw new Error("The picture could not be drawn.");
  const { width, height } = canvas;
  // An iPhone has little room for drawings and gives it back late: ten photos picked together would run out of it.
  canvas.width = canvas.height = 0;
  return { dataBase64: await base64Of(drawn), mimeType, filename: `${file.name.replace(/\.\w+$/, "")}.${extension}`, width, height };
};

const typeOf = (file: File): string => inferChatAttachmentMimeType(file.name, file.type);
const isPicture = (file: File): boolean => isRasterChatImageMimeType(typeOf(file));

interface Tray {
  /** What is in it at this moment: she takes files off while others are read. */
  held: () => readonly PendingFile[];
  add: (file: PendingFile) => void;
  /** Why her server takes nothing but pictures, if so. Asked once, and only for a file that could go. */
  onlyPictures: () => Promise<string | undefined>;
}

/** Returns why it does not go, if so. */
const put = async (file: File, { held, add, onlyPictures }: Tray): Promise<string | undefined> => {
  if (isPicture(file) && file.size > MAX_PICTURE_BYTES) return `A picture can have up to ${MAX_PICTURE_BYTES / MB} MB.`;
  // A picture is measured as it goes, smaller than it was; anything else before it is read.
  const refusal = isPicture(file) ? refusalOf(0, held()) : refusalOf(file.size, held()) ?? await onlyPictures();
  if (refusal) return refusal;
  const ready: PendingFile = isPicture(file) ? await drawnPicture(file, typeOf(file)) : { kind: "file", dataBase64: await base64Of(file), mimeType: typeOf(file), filename: file.name };
  const refusedNow = refusalOf(base64Bytes(ready.dataBase64), held());
  if (!refusedNow) add(ready);
  return refusedNow;
};

/** Reads what she picked, one after another, and puts into the tray what can go. Returns why the others cannot, a line for each reason, and which they are. */
export const readPicked = async (picked: readonly File[], tray: Tray): Promise<string | undefined> => {
  const refused: Array<{ reason: string; name: string }> = [];
  let asked: Promise<string | undefined> | undefined;
  const once: Tray = { ...tray, onlyPictures: () => asked ??= tray.onlyPictures() };
  for (const file of picked) {
    const reason = await put(file, once).catch(() => "This phone could not read it.");
    if (reason) refused.push({ reason, name: file.name });
  }
  const reasons = [...new Set(refused.map(({ reason }) => reason))];
  return reasons.map((reason) => `${reason} Not attached: ${refused.filter((other) => other.reason === reason).map(({ name }) => name).join(", ")}.`).join("\n") || undefined;
};
