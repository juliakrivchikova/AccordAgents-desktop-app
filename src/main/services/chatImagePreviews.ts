import { createHmac, randomBytes } from "node:crypto";
import { FILE_PREVIEW_PROTOCOL } from "../../shared/filePreview";
import type { ChatService } from "./chat";
import { isPicture } from "../../shared/paperFiles";
import type { ReadChatAttachmentRequest } from "../../shared/types";

/** A URL is a grant for this image only. Every fetch checks current membership,
 * including cache hits, so removing its message also retires the grant. */
export class ChatImagePreviews {
  private readonly secret = randomBytes(32);
  private readonly bytes = new Map<string, Buffer>();
  private retained = 0;
  private readonly limit = 16 * 1024 * 1024;

  url(request: ReadChatAttachmentRequest): string {
    if (typeof request?.conversationId !== "string" || typeof request.attachmentId !== "string") throw new Error("Invalid image.");
    const path = [request.conversationId, request.attachmentId].map(encodeURIComponent).join("/");
    return `${FILE_PREVIEW_PROTOCOL}://chat-image/${this.signature(path)}/${path}`;
  }

  private signature(path: string): string {
    return createHmac("sha256", this.secret).update(path).digest("hex");
  }

  async serve(url: URL, chat: ChatService): Promise<Response> {
    const [, signature, ...parts] = url.pathname.split("/");
    if (parts.length !== 2 || signature !== this.signature(parts.join("/"))) return new Response(null, { status: 404 });
    try {
      const [conversationId, attachmentId] = parts.map(decodeURIComponent);
      const request = { conversationId, attachmentId };
      const attachment = await chat.storedAttachment(request);
      if (!("width" in attachment) && !isPicture(attachment)) return new Response(null, { status: 404 });
      const key = JSON.stringify([conversationId, attachment]);
      let bytes = this.bytes.get(key);
      if (bytes) {
        this.bytes.delete(key);
        this.bytes.set(key, bytes);
      } else {
        bytes = await chat.readPreviewBytes(conversationId, attachment);
        // A remote fetch may outlive deletion or replacement of the row.
        const current = await chat.storedAttachment(request);
        if (JSON.stringify(current) !== JSON.stringify(attachment)) return new Response(null, { status: 404 });
        if (bytes.length > 0 && bytes.length <= this.limit && !this.bytes.has(key)) {
          this.bytes.set(key, bytes);
          this.retained += bytes.length;
          for (const [old, buffer] of this.bytes) {
            if (this.retained <= this.limit) break;
            this.bytes.delete(old);
            this.retained -= buffer.length;
          }
        }
      }
      return new Response(new Uint8Array(bytes), { headers: { "Content-Type": attachment.mimeType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }
}
