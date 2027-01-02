import type { ChatFileAttachment, ChatImageAttachment, ChatImageMimeType } from "./types/messages";
import type { ChatListedAttachment } from "./types/chatRequests";

export const CHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** The largest file the User's server gives her phone. */
export const PHONE_ATTACHMENT_MAX_BYTES = 4 * 1024 * 1024;
export const CHAT_FILE_MAX_ATTACHMENTS = 10;
export const CHAT_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const CHAT_ATTACHMENTS_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export const CHAT_ATTACHMENT_STORAGE_KEY_RE = /^attachments\/[A-Za-z0-9-]+(?:\.[a-z0-9]{1,16})?$/;

/** Valid stored attachment id (safe single path segment, never traversal). */
export const CHAT_ATTACHMENT_ID_RE = /^[A-Za-z0-9._-]{1,200}$/;

export function isSafeChatAttachmentId(value: unknown): value is string {
  return typeof value === "string" && CHAT_ATTACHMENT_ID_RE.test(value) && value !== "." && value !== ".." && !value.includes("..");
}

const RASTER_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

/** A picture of a chat as it is kept: what came from another device is read, never trusted. */
export function isStoredChatImage(value: unknown): value is ChatImageAttachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { id, filename, mimeType, sizeBytes, width, height, storageKey, createdAt } = value as Partial<ChatImageAttachment>;
  return isSafeChatAttachmentId(id) && typeof mimeType === "string" && RASTER_IMAGE_MIME_TYPES.has(mimeType) &&
    [filename, storageKey, createdAt].every((text) => typeof text === "string") && [sizeBytes, width, height].every((size) => typeof size === "number");
}

/** The same of a file that is no picture. */
export function isStoredChatFile(value: unknown): value is ChatFileAttachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { id, filename, mimeType, sizeBytes, storageKey, createdAt } = value as Partial<ChatFileAttachment>;
  return isSafeChatAttachmentId(id) && [filename, mimeType, createdAt].every((text) => typeof text === "string") && Number.isFinite(sizeBytes) && sizeBytes! >= 0 &&
    typeof storageKey === "string" && CHAT_ATTACHMENT_STORAGE_KEY_RE.test(storageKey);
}

export type ChatAttachmentCategory =
  | "image"
  | "pdf"
  | "code"
  | "spreadsheet"
  | "document"
  | "archive"
  | "audio"
  | "video"
  | "file";

const MIME_BY_EXTENSION: Record<string, string> = {
  // Documents & structured text
  pdf: "application/pdf",
  txt: "text/plain",
  text: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  mdx: "text/markdown",
  rst: "text/plain",
  rtf: "application/rtf",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  ndjson: "application/x-ndjson",
  json5: "application/json",
  jsonc: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  ini: "text/plain",
  cfg: "text/plain",
  conf: "text/plain",
  env: "text/plain",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  scss: "text/x-scss",
  less: "text/x-less",
  // Code
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  mts: "text/typescript",
  cts: "text/typescript",
  tsx: "text/typescript",
  py: "text/x-python",
  rb: "text/x-ruby",
  go: "text/x-go",
  rs: "text/x-rust",
  java: "text/x-java-source",
  kt: "text/x-kotlin",
  kts: "text/x-kotlin",
  swift: "text/x-swift",
  c: "text/x-c",
  h: "text/x-c",
  cc: "text/x-c++",
  cpp: "text/x-c++",
  hpp: "text/x-c++",
  cs: "text/x-csharp",
  php: "text/x-php",
  sh: "text/x-shellscript",
  bash: "text/x-shellscript",
  zsh: "text/x-shellscript",
  fish: "text/x-shellscript",
  ps1: "text/plain",
  sql: "application/sql",
  graphql: "application/graphql",
  gql: "application/graphql",
  diff: "text/x-diff",
  patch: "text/x-diff",
  ipynb: "application/x-ipynb+json",
  // Office
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  // Images
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
  // Audio / Video
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  // Archives & databases
  zip: "application/zip",
  gz: "application/gzip",
  tgz: "application/gzip",
  tar: "application/x-tar",
  bz2: "application/x-bzip2",
  xz: "application/x-xz",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  sqlite: "application/vnd.sqlite3",
  sqlite3: "application/vnd.sqlite3",
  db: "application/octet-stream"
};

/** Of the kinds a page's file field accepts: `.png`, `image/png`, `image/*`. */
export function acceptedExtensions(accept: string): string[] {
  return accept.split(",").map((kind) => kind.trim().toLowerCase()).flatMap((kind) => {
    if (kind.startsWith(".")) return kind.slice(1);
    const ofKind = (mime: string): boolean => kind.endsWith("/*") ? mime.startsWith(kind.slice(0, -1)) : mime === kind;
    return Object.keys(MIME_BY_EXTENSION).filter((extension) => ofKind(MIME_BY_EXTENSION[extension]!));
  });
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/json": "json",
  "text/html": "html",
  "application/xml": "xml",
  "text/xml": "xml",
  "application/zip": "zip",
  "application/gzip": "gz",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx"
};

const CODE_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
  "py", "rb", "go", "rs", "java", "kt", "kts", "swift",
  "c", "h", "cc", "cpp", "hpp", "cs", "php",
  "sh", "bash", "zsh", "fish", "ps1", "sql", "graphql", "gql",
  "html", "htm", "css", "scss", "less", "xml", "yaml", "yml", "toml",
  "json", "jsonl", "ndjson", "json5", "jsonc", "diff", "patch", "ipynb"
]);

const SPREADSHEET_EXTENSIONS = new Set(["csv", "tsv", "xls", "xlsx", "xlsm", "ods", "numbers"]);
const DOCUMENT_EXTENSIONS = new Set(["txt", "text", "log", "md", "markdown", "mdx", "rst", "rtf", "doc", "docx", "odt", "pages", "ppt", "pptx", "odp", "key"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico", "avif", "heic", "heif", "tif", "tiff"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "webm", "mkv", "avi"]);

const TEXT_MIME_EXACT = new Set([
  "application/json",
  "application/x-ndjson",
  "application/xml",
  "application/yaml",
  "application/toml",
  "application/sql",
  "application/graphql",
  "application/javascript",
  "application/typescript",
  "application/x-ipynb+json",
  "application/rtf",
  "image/svg+xml"
]);

export function isRasterChatImageMimeType(mimeType: string | undefined): mimeType is ChatImageMimeType {
  if (typeof mimeType !== "string") return false;
  return RASTER_IMAGE_MIME_TYPES.has(mimeType.toLowerCase().trim());
}

export function chatAttachmentExtension(filename: string | undefined): string {
  if (typeof filename !== "string") return "";
  const base = filename.trim().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  const raw = base.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,16}$/.test(raw) ? raw : "";
}

export function normalizeChatAttachmentMimeType(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.split(";")[0]?.toLowerCase().trim() ?? "";
  if (!cleaned || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function inferChatAttachmentMimeType(filename?: string, providedMimeType?: string): string {
  const normalized = normalizeChatAttachmentMimeType(providedMimeType);
  if (normalized && normalized !== "application/octet-stream") {
    return normalized;
  }
  const ext = chatAttachmentExtension(filename);
  if (ext && Object.prototype.hasOwnProperty.call(MIME_BY_EXTENSION, ext)) {
    return MIME_BY_EXTENSION[ext];
  }
  return normalized ?? "application/octet-stream";
}

export function sanitizeChatAttachmentExtension(filename?: string, mimeType?: string): string {
  const fromName = chatAttachmentExtension(filename);
  if (fromName) return fromName;
  const normalized = normalizeChatAttachmentMimeType(mimeType);
  return (normalized && Object.prototype.hasOwnProperty.call(EXTENSION_BY_MIME, normalized) && EXTENSION_BY_MIME[normalized]) || "";
}

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const KNOWN_BINARY_EXTENSIONS = new Set([
  "pdf", "zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar",
  "xls", "xlsx", "xlsm", "ods", "numbers", "doc", "docx", "odt", "pages", "ppt", "pptx", "odp", "key",
  "png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "avif", "heic", "heif", "tif", "tiff",
  "mp3", "wav", "m4a", "ogg", "flac", "aac", "mp4", "mov", "webm", "mkv", "avi",
  "wasm", "exe", "dmg", "pkg", "deb", "rpm", "apk", "ipa", "db", "sqlite", "sqlite3", "parquet",
  "woff", "woff2", "ttf", "otf", "eot", "pyc", "class", "so", "dylib", "dll"
]);

const KNOWN_BINARY_MIME_EXACT = new Set([
  "application/pdf",
  "application/zip",
  "application/gzip",
  "application/x-tar",
  "application/x-7z-compressed",
  "application/vnd.rar",
  "application/wasm",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation"
]);

/** As long as a name can be: in characters as it is shown, in bytes as a Linux disk takes it. */
const FILENAME_MAX_CHARS = 120;
const FILENAME_MAX_BYTES = 255;
const encoder = new TextEncoder();

/** The beginning of a text that has room, cut between what reads as characters: an emoji or an accented letter stays whole. */
function cutToRoom(text: string, chars: number, bytes: number): string {
  const hasRoom = (part: string): boolean => part.length <= chars && encoder.encode(part).length <= bytes;
  if (hasRoom(text)) return text;
  let kept = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (!hasRoom(kept + segment)) break;
    kept += segment;
  }
  return kept;
}

/** The one rule for the name of a picture or a file, as it is shown, sent and
 *  written to a disk: it keeps its letters in any language. Taken out is only
 *  what is unsafe: the folders before it, control characters (those that turn
 *  the reading direction could show another extension), what no name on
 *  Windows can have, dots and spaces at its end. Too long a name is cut, its
 *  extension kept. Undefined: nothing is left of it. */
function safeFilename(filename: string | undefined): string | undefined {
  const name = (typeof filename === "string" ? filename : "").trim().split(/[\\/]/).pop()!.trim()
    .replace(/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069<>:"|?*]/gu, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/, "");
  const extension = chatAttachmentExtension(name);
  const suffix = extension ? name.slice(-extension.length - 1) : "";
  const stem = name.slice(0, name.length - suffix.length).replace(/[. ]+$/, "");
  const allowed = WINDOWS_RESERVED_NAME_RE.test(`${stem}${suffix}`) ? `_${stem}` : stem;
  const kept = cutToRoom(allowed, FILENAME_MAX_CHARS - suffix.length, FILENAME_MAX_BYTES - suffix.length).replace(/[. ]+$/, "");
  return kept ? `${kept}${suffix}` : undefined;
}

export function normalizeChatFileFilename(filename: string | undefined, mimeType: string, index: number): string {
  const extension = sanitizeChatAttachmentExtension(filename, mimeType);
  return safeFilename(filename) ?? `file-${index + 1}${extension ? `.${extension}` : ""}`;
}

/** A picture's name ends as its bytes are, whatever it was called. */
export function normalizeChatImageFilename(filename: string | undefined, mimeType: ChatImageMimeType, index: number): string {
  const extension = EXTENSION_BY_MIME[mimeType];
  const fallback = `image-${index + 1}.${extension}`;
  const name = safeFilename(filename) ?? fallback;
  const named = inferChatAttachmentMimeType(name);
  if (named === mimeType) return name;
  const stem = named === "application/octet-stream" ? name : name.slice(0, -chatAttachmentExtension(name).length - 1);
  return safeFilename(`${stem}.${extension}`) ?? fallback;
}

export function isKnownBinaryChatAttachment(filename: string, mimeType: string): boolean {
  const normalized = normalizeChatAttachmentMimeType(mimeType) ?? "";
  const ext = chatAttachmentExtension(filename);
  if (normalized === "image/svg+xml") return false;
  // OS MIME tables frequently map TypeScript `.ts`/`.mts`/`.cts` files to MPEG-2
  // transport streams (`video/mp2t`, `video/vnd.dlna.mpeg-tts`); fall through to
  // bounded byte sniffing so source code still reads as UTF-8 text.
  if (normalized.startsWith("video/") && (ext === "ts" || ext === "mts" || ext === "cts")) return false;
  if (
    KNOWN_BINARY_MIME_EXACT.has(normalized) ||
    normalized.startsWith("image/") ||
    normalized.startsWith("audio/") ||
    normalized.startsWith("video/") ||
    normalized.startsWith("font/")
  ) {
    return true;
  }
  return Boolean(ext && KNOWN_BINARY_EXTENSIONS.has(ext));
}

export function isTextChatAttachment(filename: string, mimeType: string): boolean {
  const normalized = normalizeChatAttachmentMimeType(mimeType) ?? "";
  if (normalized.startsWith("text/") || TEXT_MIME_EXACT.has(normalized) || normalized.endsWith("+json") || normalized.endsWith("+xml")) {
    return true;
  }
  const ext = chatAttachmentExtension(filename);
  return Boolean(ext && (CODE_EXTENSIONS.has(ext) || ext === "txt" || ext === "text" || ext === "log" || ext === "md" || ext === "markdown" || ext === "mdx" || ext === "csv" || ext === "tsv" || ext === "ini" || ext === "cfg" || ext === "conf" || ext === "env" || ext === "rst" || ext === "svg"));
}

export function chatAttachmentCategory(filename: string, mimeType: string): ChatAttachmentCategory {
  const normalized = normalizeChatAttachmentMimeType(mimeType) ?? "";
  const ext = chatAttachmentExtension(filename);
  if (normalized === "application/pdf" || ext === "pdf") return "pdf";
  if (normalized.startsWith("image/") || IMAGE_EXTENSIONS.has(ext)) return "image";
  if (normalized.startsWith("audio/") || AUDIO_EXTENSIONS.has(ext)) return "audio";
  if ((normalized.startsWith("video/") && ext !== "ts" && ext !== "mts" && ext !== "cts") || VIDEO_EXTENSIONS.has(ext)) return "video";
  if (SPREADSHEET_EXTENSIONS.has(ext) || normalized === "text/csv" || normalized === "text/tab-separated-values") return "spreadsheet";
  if (ARCHIVE_EXTENSIONS.has(ext) || normalized === "application/zip" || normalized === "application/gzip") return "archive";
  if (CODE_EXTENSIONS.has(ext)) return "code";
  if (DOCUMENT_EXTENSIONS.has(ext) || normalized.startsWith("text/")) return "document";
  return "file";
}

export function formatFileExtensionLabel(filename: string, mimeType?: string): string {
  const ext = sanitizeChatAttachmentExtension(filename, mimeType);
  return ext ? ext.toUpperCase() : "FILE";
}

/** Shared newest-first ordering and deduplication for chat attachments (used by
 *  both main `listChatAttachments` and renderer `collectChatSideFiles`). Expects
 *  `groups` ordered newest message first. */
export function orderChatListedAttachments(
  groups: ReadonlyArray<{ files: readonly ChatFileAttachment[]; images: readonly ChatImageAttachment[] }>
): ChatListedAttachment[] {
  const byId = new Map<string, { item: ChatListedAttachment; createdAtMs: number; order: number }>();
  let order = 0;
  const push = (item: ChatListedAttachment, createdAt: string | undefined): void => {
    const parsed = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN;
    const createdAtMs = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    const existing = byId.get(item.id);
    if (!existing || createdAtMs > existing.createdAtMs) {
      byId.set(item.id, { item, createdAtMs, order: order++ });
    }
  };
  for (const group of groups) {
    for (const file of group.files) {
      push({ kind: "file", id: file.id, filename: file.filename, mimeType: file.mimeType, sizeBytes: file.sizeBytes }, file.createdAt);
    }
    for (let index = group.images.length - 1; index >= 0; index -= 1) {
      const image = group.images[index]!;
      const width = typeof image.width === "number" && Number.isFinite(image.width) && image.width > 0 ? image.width : undefined;
      const height = typeof image.height === "number" && Number.isFinite(image.height) && image.height > 0 ? image.height : undefined;
      push(
        {
          kind: "image",
          id: image.id,
          filename: image.filename,
          mimeType: image.mimeType,
          sizeBytes: image.sizeBytes,
          ...(width !== undefined && height !== undefined ? { width, height } : {})
        },
        image.createdAt
      );
    }
  }
  return Array.from(byId.values())
    .sort((left, right) => {
      if (left.createdAtMs !== right.createdAtMs) return right.createdAtMs - left.createdAtMs;
      return left.order - right.order;
    })
    .map((entry) => entry.item);
}
