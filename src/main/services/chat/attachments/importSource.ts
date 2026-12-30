import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import type { ChatAgentPermissions, Conversation } from "../../../../shared/types";
import { isPathInside } from "../choices/mentions";
import type { ChatAppMcpActor, ChatAttachmentImportSourceRoot } from "../types";
import { formatBytes } from "./imageRecords";
import type { ChatAttachmentImportSource } from "./types";

/** The file a member's tool call names by path, once it is one this turn may read: inside the repository, no symlink. */
export async function resolveImportSource(
  conversation: Conversation,
  actor: ChatAppMcpActor,
  sourcePath: string,
  maxBytes: number,
  log: (event: string, payload: Record<string, unknown>) => void
): Promise<ChatAttachmentImportSource> {
  const runPermissions = actor.runPermissions
    ? normalizeChatAgentPermissions(actor.runPermissions)
    : undefined;
  if (!runPermissions) {
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath import permission could not be verified for this member run. Cause: the app MCP token does not include a run-scoped permission snapshot. Fix: retry in a new member turn."
    );
  }
  const allowedRoots = await chatAttachmentImportRoots(conversation, runPermissions);
  if (allowedRoots.length === 0) {
    throw new Error(
      "AttachmentImportDenied. Problem: this member run has no allowed import roots. Cause: sourcePath imports require repoRead for selected-repository files. Fix: request repoRead."
    );
  }

  const candidatePath = path.isAbsolute(sourcePath)
    ? path.resolve(sourcePath)
    : conversation.repoPath && runPermissions.repoRead
      ? path.resolve(conversation.repoPath, sourcePath)
      : undefined;
  if (!candidatePath) {
    throw new Error(
      "AttachmentImportDenied. Problem: relative sourcePath cannot be resolved. Cause: relative imports require repoRead and a selected repository. Fix: pass a repository-relative path in a repo-enabled chat."
    );
  }
  const normalizedCandidatePath = path.resolve(candidatePath);
  const lexicalRoot = allowedRoots.find((root) =>
    isPathInside(root.rootPath, normalizedCandidatePath) ||
    isPathInside(root.realPath, normalizedCandidatePath)
  );
  if (!lexicalRoot) {
    log("chat.attachments.import-denied", {
      conversationId: conversation.id,
      participantId: actor.participantId,
      reason: "outside-allowed-roots"
    });
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath is outside allowed roots for this run. Cause: sourcePath imports are limited to the selected repository when repoRead is granted. Fix: use a file path inside the selected repository."
    );
  }

  let linkInfo: Awaited<ReturnType<typeof lstat>>;
  try {
    linkInfo = await lstat(normalizedCandidatePath);
  } catch (error) {
    throw new Error(
      `AttachmentImportDenied. Problem: sourcePath could not be inspected. Cause: ${error instanceof Error ? error.message : String(error)}. Fix: pass an existing file path visible to this run.`
    );
  }
  if (linkInfo.isSymbolicLink()) {
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath points to a symlink. Cause: importing through symlinks could escape allowed roots. Fix: pass the real file path inside an allowed root."
    );
  }
  if (linkInfo.isDirectory()) {
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath points to a directory. Cause: an attachment requires a file path. Fix: pass a file."
    );
  }
  if (!linkInfo.isFile()) {
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath is not a regular file. Cause: only regular files can be imported. Fix: pass a file."
    );
  }
  if (linkInfo.size > maxBytes) {
    throw new Error(`FileTooLarge. Problem: sourcePath is ${formatBytes(linkInfo.size)}. Cause: files here can be up to ${formatBytes(maxBytes)}. Fix: make it smaller (crop or compress a picture) and try again.`);
  }

  let realFilePath: string;
  try {
    realFilePath = await realpath(normalizedCandidatePath);
  } catch (error) {
    throw new Error(
      `AttachmentImportDenied. Problem: sourcePath could not be resolved. Cause: ${error instanceof Error ? error.message : String(error)}. Fix: pass an existing file path visible to this run.`
    );
  }
  const allowedRoot = allowedRoots.find((root) => isPathInside(root.realPath, realFilePath));
  if (!allowedRoot) {
    log("chat.attachments.import-denied", {
      conversationId: conversation.id,
      participantId: actor.participantId,
      reason: "outside-allowed-roots"
    });
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath is outside allowed roots for this run. Cause: sourcePath imports are limited to the selected repository when repoRead is granted. Fix: use a file path inside the selected repository."
    );
  }
  const fileInfo = await stat(realFilePath);
  if (!fileInfo.isFile()) {
    throw new Error(
      "AttachmentImportDenied. Problem: sourcePath is not a regular file after resolution. Cause: only regular files can be imported. Fix: pass a file."
    );
  }
  if (fileInfo.size > maxBytes) {
    throw new Error(`FileTooLarge. Problem: sourcePath is ${formatBytes(fileInfo.size)}. Cause: files here can be up to ${formatBytes(maxBytes)}. Fix: make it smaller (crop or compress a picture) and try again.`);
  }
  return { realPath: realFilePath, root: allowedRoot.root, dev: fileInfo.dev, ino: fileInfo.ino };
}

async function chatAttachmentImportRoots(
  conversation: Conversation,
  runPermissions: ChatAgentPermissions
): Promise<Array<{ root: ChatAttachmentImportSourceRoot; rootPath: string; realPath: string }>> {
  const roots: Array<{ root: ChatAttachmentImportSourceRoot; rootPath: string; realPath: string }> = [];
  const addRoot = async (root: ChatAttachmentImportSourceRoot, rootPath: string | undefined): Promise<void> => {
    if (!rootPath) {
      return;
    }
    const normalizedRootPath = path.resolve(rootPath);
    const realRoot = await realpath(rootPath).catch(() => undefined);
    if (!realRoot || roots.some((item) => item.realPath === realRoot)) {
      return;
    }
    roots.push({ root, rootPath: normalizedRootPath, realPath: realRoot });
  };

  if (runPermissions.repoRead && conversation.repoPath) {
    await addRoot("repo", conversation.repoPath);
  }
  return roots;
}

export async function readFileWithMaxBytes(source: ChatAttachmentImportSource, maxBytes: number): Promise<Buffer> {
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(source.realPath, fsConstants.O_RDONLY | noFollow);
  } catch (error) {
    throw new Error(
      `AttachmentImportDenied. Problem: sourcePath could not be opened safely. Cause: ${error instanceof Error ? error.message : String(error)}. Fix: pass a stable regular file inside the selected repository.`
    );
  }

  try {
    const fileInfo = await file.stat();
    if (!fileInfo.isFile()) {
      throw new Error(
        "AttachmentImportDenied. Problem: sourcePath is not a regular file after opening. Cause: only regular files can be imported. Fix: pass a file."
      );
    }
    if (fileInfo.dev !== source.dev || fileInfo.ino !== source.ino) {
      throw new Error(
        "AttachmentImportDenied. Problem: sourcePath changed during import. Cause: the validated file is not the same file that would be read. Fix: retry with a stable file inside the selected repository."
      );
    }
    if (fileInfo.size > maxBytes) {
      throw new Error(`FileTooLarge. Problem: sourcePath is ${formatBytes(fileInfo.size)}. Cause: files here can be up to ${formatBytes(maxBytes)}. Fix: make it smaller (crop or compress a picture) and try again.`);
    }

    const chunks: Buffer[] = [];
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let totalBytes = 0;
    while (true) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new Error(`FileTooLarge. Problem: sourcePath grew beyond ${formatBytes(maxBytes)} while reading. Cause: the file changed during import. Fix: retry with a stable file under the size limit.`);
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }

    const afterInfo = await file.stat();
    if (afterInfo.dev !== source.dev || afterInfo.ino !== source.ino) {
      throw new Error(
        "AttachmentImportDenied. Problem: sourcePath changed during import. Cause: the validated file is not the same file that was read. Fix: retry with a stable file inside the selected repository."
      );
    }
    return Buffer.concat(chunks, totalBytes);
  } finally {
    await file.close().catch(() => undefined);
  }
}
