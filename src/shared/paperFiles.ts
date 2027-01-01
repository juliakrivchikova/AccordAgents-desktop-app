import { CHAT_ATTACHMENT_STORAGE_KEY_RE, chatAttachmentExtension, isSafeChatAttachmentId } from "./chatAttachments";
import { isDeviceEventBlobReference } from "./deviceEventBlobs";
import { DOCUMENT_INLINE, documentText, textsOfBlock, type PlacedBlock } from "./documentText";
import { parseMarkdownInline, type MarkdownInlineNode } from "./markdownInline";
import type { ArtifactFile } from "./types/artifacts";

/** How many files a paper holds, its pictures included. */
export const PAPER_FILES_MAX = 100;

/** What an app draws in a text; any other file is listed under it. */
const DRAWN_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]);

export const isPicture = ({ mimeType }: Pick<ArtifactFile, "mimeType">): boolean => DRAWN_TYPES.has(mimeType);

/** The same for two names that read the same: what a file system or a writer does to an accent or a space is no difference. */
const nameKey = (name: string): string => name.normalize("NFC").replace(/\s+/g, " ").trim();

const decoded = (name: string): string => {
  try { return decodeURIComponent(name); } catch { return name; }
};

/** The file a text names: as written, with its address signs read, or by the last part of a path. */
export function paperFileNamed<File extends Pick<ArtifactFile, "filename">>(files: readonly File[] | undefined, name: string): File | undefined {
  if (!files?.length) return undefined;
  const read = decoded(name);
  for (const written of [name, read, read.split(/[\\/]/).pop()!]) {
    const file = files.find(({ filename }) => nameKey(filename) === nameKey(written));
    if (file) return file;
  }
  return undefined;
}

/** The names of the pictures a text shows, each once. */
export function picturesIn(content: string): string[] {
  const names = new Set<string>();
  const take = (nodes: readonly MarkdownInlineNode[]): void => nodes.forEach((node) => {
    if (node.type === "picture") names.add(node.name);
    else if ("children" in node) take(node.children);
  });
  const walk = (blocks: readonly PlacedBlock[]): void => blocks.forEach(({ block, inner }) => {
    walk(inner);
    if (block.type !== "code") textsOfBlock(block).forEach((text) => text.split("\n").forEach((line) => take(parseMarkdownInline(line, DOCUMENT_INLINE))));
  });
  if (content.includes("![")) walk(documentText(content).blocks);
  return [...names];
}

/** The picture a text shows by this name, when the paper has it. */
export const pictureNamed = (files: readonly ArtifactFile[] | undefined, name: string): ArtifactFile | undefined => {
  const file = paperFileNamed(files, name);
  return file && isPicture(file) ? file : undefined;
};

/** The pictures a text shows that the paper does not have (yet). */
export const missingPictures = (content: string, files: readonly ArtifactFile[] | undefined): string[] =>
  picturesIn(content).filter((name) => !pictureNamed(files, name));

/** A paper's files once `content` is its text: a picture shown in a version stays a part of the text for good. */
export function withPicturesOf(content: string, files: readonly ArtifactFile[]): ArtifactFile[] {
  const shown = new Set(picturesIn(content).map((name) => pictureNamed(files, name)?.id));
  return files.map((file) => (shown.has(file.id) && !file.inText ? { ...file, inText: true } : file));
}

/** What is listed under a text: the files that are no part of it. */
export const listedFiles = (content: string, files: readonly ArtifactFile[] | undefined): ArtifactFile[] =>
  withPicturesOf(content, files ?? []).filter(({ inText }) => !inText);

/** The name a file gets in a paper: its own, or with a number when another file has it. A text finds a file by its name, so no file ever takes the name of another. */
export function freeFileName(filename: string, files: readonly Pick<ArtifactFile, "filename">[]): string {
  const name = nameKey(filename);
  const taken = new Set(files.map((file) => nameKey(file.filename).toLowerCase()));
  const extension = chatAttachmentExtension(name);
  const stem = extension ? name.slice(0, -extension.length - 1) : name;
  let free = name;
  for (let number = 2; taken.has(free.toLowerCase()); number += 1) free = `${stem} ${number}${extension ? `.${name.slice(-extension.length)}` : ""}`;
  return free;
}

/** A picture as a text shows it. */
export function pictureMarkdown(filename: string): string {
  const extension = chatAttachmentExtension(filename);
  const words = (extension ? filename.slice(0, -extension.length - 1) : filename).replace(/[[\]]/g, "");
  const written = `![${words}](${filename})`;
  const [read] = parseMarkdownInline(written, DOCUMENT_INLINE);
  return read?.type === "picture" && read.name === filename ? written : `![${words}](<${filename}>)`;
}

export function isArtifactFile(value: unknown): value is ArtifactFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const file = value as Partial<ArtifactFile>;
  return isSafeChatAttachmentId(file.id) && [file.filename, file.mimeType, file.createdAt, file.addedBy].every((text) => typeof text === "string" && text !== "" && text.length <= 1_000) &&
    Number.isSafeInteger(file.sizeBytes) && file.sizeBytes! >= 0 && typeof file.storageKey === "string" && CHAT_ATTACHMENT_STORAGE_KEY_RE.test(file.storageKey) &&
    [file.width, file.height].every((side) => side === undefined || (Number.isSafeInteger(side) && side > 0)) &&
    (file.hubBlob === undefined || isDeviceEventBlobReference(file.hubBlob)) && (file.inText === undefined || file.inText === true);
}
