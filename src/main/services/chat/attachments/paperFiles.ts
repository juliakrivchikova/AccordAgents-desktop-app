import { rm } from "node:fs/promises";
import path from "node:path";
import type {
  AddedArtifactFile, ArtifactFile, ArtifactReadResult, ArtifactReferenceRequest, ArtifactResult, ChatAttachment, ChatFileInput, Conversation
} from "../../../../shared/types";
import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REVISE_TOOL } from "../../../../shared/appMcpToolContracts";
import { CHAT_FILE_MAX_BYTES, CHAT_IMAGE_MAX_BYTES, isRasterChatImageMimeType } from "../../../../shared/chatAttachments";
import { isPicture, paperFileNamed, pictureMarkdown } from "../../../../shared/paperFiles";
import type { ArtifactClient } from "../../artifactClient";
import { readOtherChatArtifactsViaServer } from "../../memoryTools";
import type { ChatDependencies } from "../dependencies";
import type { ChatModules } from "../modules";
import type { ChatAppMcpActor } from "../types";
import { detectChatImageMimeType, imageHeadDimensions } from "./imageRecords";
import { readFileWithMaxBytes, resolveImportSource } from "./importSource";

/** The largest side a model takes a picture with. */
const MODEL_PICTURE_SIDE = 8_000;
const HEAD_CHARS = 64;

const said = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const refused = <T>(error: unknown): ArtifactResult<T> => ({ ok: false, error: { code: "invalid_request", message: error instanceof Error ? error.message : String(error) } });

/** The files of papers on this device: their bytes are kept with the chat's
 *  other files, and reach the User's server with the paper's own change
 *  (serverFiles.ts); which file is in which paper the server decides. */
export class PaperFiles {
  /** Set where the papers of this device are made; none in a program that has no papers. */
  papers?: Pick<ArtifactClient, "addFile" | "file" | "list" | "read" | "refresh">;

  constructor(
    private readonly chat: Pick<ChatModules, "attachments" | "chatReadTools" | "memberSessions" | "store">,
    private readonly deps: Pick<ChatDependencies, "debugLogs">
  ) {}

  stored(conversationId: string, fileId: string): Promise<ArtifactFile | undefined> {
    return this.papers?.file(conversationId, fileId) ?? Promise.resolve(undefined);
  }

  async add(actor: string, paper: ArtifactReferenceRequest, input: ChatFileInput): Promise<ArtifactResult<AddedArtifactFile>> {
    if (!this.papers) return refused("Papers are not available here.");
    const { conversationId } = paper;
    let kept: { attachments: ArtifactFile[]; writtenPaths: string[] };
    try {
      // By its bytes: a picture under another type's name is still what it is.
      const mimeType = typeof input?.dataBase64 === "string" ? detectChatImageMimeType(Buffer.from(input.dataBase64.slice(0, HEAD_CHARS), "base64")) : undefined;
      kept = await this.chat.attachments.prepareFileAttachments(conversationId, [{ ...input, ...(mimeType ? { mimeType } : {}) }]) as typeof kept;
    } catch (error) {
      return refused(error);
    }
    const [file] = kept.attachments;
    const added = await this.papers.addFile(actor, { ...paper, file: { ...file!, ...(isPicture(file!) ? pictureSize(input.dataBase64) : {}) } });
    // Not confirmed is not refused: the server may still take it.
    const unused = added.ok ? added.value.file.id !== file!.id : added.error.code !== "server_unavailable";
    if (unused) await Promise.all(kept.writtenPaths.map((written) => rm(written, { force: true }).catch(() => undefined)));
    return added;
  }

  async addForTool(actor: ChatAppMcpActor, member: string, args: Record<string, unknown>): Promise<ArtifactResult<Record<string, unknown>>> {
    const sourcePath = said(args.sourcePath);
    if (!sourcePath) return refused("Pass sourcePath: the path of the file to add.");
    let input: ChatFileInput;
    try {
      const conversation: Conversation = await this.chat.store.requireChat(actor.conversationId);
      const source = await resolveImportSource(conversation, actor, sourcePath, CHAT_FILE_MAX_BYTES, (event, payload) => void this.deps.debugLogs.write(event, payload));
      const bytes = await readFileWithMaxBytes(source, CHAT_FILE_MAX_BYTES);
      input = { filename: said(args.filename) ?? path.basename(source.realPath), dataBase64: bytes.toString("base64") };
    } catch (error) {
      return refused(error);
    }
    const added = await this.add(member, { conversationId: actor.conversationId, artifactId: said(args.artifactId), name: said(args.name) }, input);
    if (!added.ok) return added;
    const { artifactId, file } = added.value;
    const note = !isPicture(file) ? "The paper lists it under its text, and the User opens it there."
      : file.inText ? "The paper's text shows it now, in the place where it names it."
        : `To show it in the text, put this markdown on a line of its own where it helps, with ${APP_ARTIFACT_REVISE_TOOL}. Until then the paper lists it under its text.`;
    return { ok: true, value: { artifactId, file: paperFileForTool(file), ...(isPicture(file) ? { markdown: pictureMarkdown(file.filename) } : {}), note } };
  }

  /** A file of a paper, of this chat or of another one of its project, read as an attachment of the chat is. */
  async readForTool(actor: ChatAppMcpActor, member: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const [name, conversationId] = [said(args.file), said(args.conversationId) ?? actor.conversationId];
    const asked = { artifactId: said(args.artifactId), name: said(args.name) };
    let paper: ArtifactReadResult;
    if (conversationId === actor.conversationId) {
      const read = await this.papers?.read(member, { conversationId, ...asked });
      if (!read?.ok) return { ok: false, error: read?.error ?? { code: "not_found", message: "Papers are not available here." } };
      paper = read.value;
    } else {
      paper = (await readOtherChatArtifactsViaServer(this.chat.memberSessions.memoryAccess?.(), actor, { conversationId, op: "read", ...asked })).result as ArtifactReadResult;
    }
    const files = paper.lifecycle === "published" ? paper.files ?? [] : [];
    const file = files.find(({ id }) => id === name) ?? (name ? paperFileNamed(files, name) : undefined);
    if (!file) {
      const names = files.map(({ filename }) => `"${filename}"`).join(", ");
      return { ok: false, error: { code: "not_found", message: `"${paper.summary.name}" has ${names ? `no file "${name ?? ""}". Its files: ${names}.` : `no files. ${APP_ARTIFACT_READ_TOOL} lists the files of a paper.`}` } };
    }
    return { artifactId: paper.summary.id, ...await this.chat.chatReadTools.attachmentForTool(conversationId, asModelReads(file), false) };
  }
}

/** How large a picture is drawn: its place in a text is kept while it loads. */
function pictureSize(dataBase64: string): { width: number; height: number } | undefined {
  const raster = imageHeadDimensions(dataBase64);
  if (raster) return raster;
  const head = Buffer.from(dataBase64.slice(0, 8_192), "base64");
  const whole = ([width = 0, height = 0]: readonly number[]): { width: number; height: number } | undefined =>
    (Math.round(width) > 0 && Math.round(height) > 0 ? { width: Math.round(width), height: Math.round(height) } : undefined);
  if (head.length >= 10 && /^GIF8[79]a$/.test(head.toString("latin1", 0, 6))) return whole([head.readUInt16LE(6), head.readUInt16LE(8)]);
  const root = /<svg\b[^>]*>/i.exec(head.toString("utf8"))?.[0] ?? "";
  const side = (name: string): number => Number(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`).exec(root)?.[1] ?? 0);
  return whole([side("width"), side("height")]) ?? whole(/\sviewBox\s*=\s*["']([^"']+)/.exec(root)?.[1]?.trim().split(/[\s,]+/).slice(2).map(Number) ?? []);
}

/** A picture a model cannot take goes as a file: its path. */
function asModelReads(file: ArtifactFile): ChatAttachment {
  const { width, height, ...rest } = file;
  const { mimeType, sizeBytes } = file;
  if (!isRasterChatImageMimeType(mimeType) || !width || !height || Math.max(width, height) > MODEL_PICTURE_SIDE || sizeBytes > CHAT_IMAGE_MAX_BYTES) return rest;
  return { ...rest, mimeType, width, height };
}

/** What a member is told of a file: where its bytes are kept is the app's own. */
export function paperFileForTool({ id, filename, mimeType, sizeBytes, width, height, addedBy, inText }: ArtifactFile): Record<string, unknown> {
  return { id, name: filename, mimeType, sizeBytes, ...(width && height ? { width, height } : {}), addedBy, standsInText: Boolean(inText) };
}
