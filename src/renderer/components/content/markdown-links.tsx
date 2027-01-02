import { createContext, useContext, type ReactNode } from "react";
import { FilesIcon } from "@phosphor-icons/react";
import { MarkdownPieces, type MarkdownPiece } from "@/components/content/markdown";
import { t, useLocale } from "@/renderer/lib/i18n";
import { ArtifactsContext, PaperLinkContext } from "../artifacts/artifacts-context";
import { ExternalLinkContext } from "../browser/external-link-context";
import { FileLinkAuthorContext } from "../files/file-panel-context";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import { linkedTextPieces } from "../../../shared/markdownInline";

// A clickable reference to another chat message. Authors write `[label](#msg:<id>)` (or a bare
// `#msg:<id>`); we render a link that scrolls the referenced message into view and flashes it.
// This keeps the user-facing text clean instead of leaking raw message ids.

export type MessageFocusHandler = (messageId: string) => boolean | void;

export const MessageLinkContext = createContext<MessageFocusHandler | undefined>(undefined);


export function focusRenderedMessage(
  root: ParentNode | null | undefined,
  messageId: string,
  options: { scroll?: boolean } = {}
): boolean {
  if (!root || typeof window === "undefined") {
    return false;
  }
  const el = Array.from(root.querySelectorAll<HTMLElement>("[data-message-id]"))
    .find((candidate) => candidate.dataset.messageId === messageId);
  if (!el) {
    return false;
  }
  markRenderedMessage(root, el, options);
  return true;
}

/** Marks one drawn message as the one gone to (the mark leaves every other
 *  message under `root`) and flashes it; scrolls to it unless told not to. */
export function markRenderedMessage(root: ParentNode, el: HTMLElement, options: { scroll?: boolean } = {}): void {
  if (options.scroll !== false) {
    el.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
  }
  root.querySelectorAll<HTMLElement>(".message-focused")
    .forEach((candidate) => candidate.classList.remove("message-focused"));
  el.classList.add("message-focused");
  el.classList.add("message-flash");
  window.setTimeout(() => el.classList.remove("message-flash"), 1500);
}

/** How anything in the chat goes to a message: the chat scrolls to it and
 *  marks it, loading older messages when it is far above; without a chat
 *  view, the message on screen is scrolled to. */
export function useFocusChatMessage(): (messageId: string) => void {
  const focusMessage = useContext(MessageLinkContext);
  return (messageId) => {
    if (focusMessage?.(messageId) === true) {
      return;
    }
    if (typeof document !== "undefined") {
      focusRenderedMessage(document, messageId);
    }
  };
}

export function MessageLink({ messageId, label }: { messageId: string; label: string }): JSX.Element {
  const focusMessage = useFocusChatMessage();
  const activate = (): void => focusMessage(messageId);

  return (
    <a
      className="message-link"
      role="button"
      tabIndex={0}
      onClick={(event) => { event.preventDefault(); activate(); }}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } }}
    >
      {label}
    </a>
  );
}

// A reference to a chat artifact: `[label](#artifact:<id>)` or bare `#artifact:<id>`.
// A chip in the text, as a chat's and a member's are (the User, 2027-01-01).
// The link always shows the artifact's CURRENT name (falling back to the authored
// label if the artifact is unknown), while approval stays in the hover text. It
// never embeds the artifact body. Activating it opens the artifact in the panel,
// one of another chat in that chat; `onOpen` opens it at a place of its own.
// Every name that opens its paper is this chip (the User, 2027-01-02).
export function ArtifactLink({ artifactId, label, inert, onOpen }: { artifactId: string; label?: string; inert?: boolean; onOpen?: () => void }): JSX.Element {
  useLocale();
  const artifacts = useContext(ArtifactsContext);
  const open = useContext(PaperLinkContext);
  const summary = artifacts?.byId.get(artifactId);
  const name = summary?.name ?? label ?? t("paper");
  // Opening another document would drop an edit in progress: the name only.
  if (inert) {
    return (
      <span className="chat-member-chip" aria-disabled="true" data-testid="artifact-link">
        <FilesIcon size={14} aria-hidden />
        <span>{name}</span>
      </span>
    );
  }
  const title = summary
    ? t('Open paper "{name}" · {status}', { name: summary.name, status: t(artifactSummaryStatusLabel(summary)) })
    : t("Paper reference");
  return (
    <button type="button" className="chat-member-chip" title={title} data-testid="artifact-link" onClick={onOpen ?? (() => open?.(artifactId))}>
      <FilesIcon size={14} aria-hidden />
      <span>{name}</span>
    </button>
  );
}

/** Plain text (a subject) as written, but for the documents and the web
 *  addresses in it, which are links as in a message (inert: their words,
 *  not opening anything). */
export function LinkedText({ text, inert }: { text: string; inert?: boolean }): JSX.Element {
  return <MarkdownPieces pieces={linkedTextPieces(text)} parts={{ piece: (piece) => drawLinkedPiece(piece, inert) }} />;
}

const drawLinkedPiece = (piece: MarkdownPiece, inert?: boolean): ReactNode => {
  switch (piece.type) {
    case "artifactLink":
      return <ArtifactLink artifactId={piece.artifactId} label={piece.label} inert={inert} />;
    case "externalLink":
      return inert ? piece.label : <ExternalLink url={piece.url} label={piece.label} />;
    // linkedTextPieces reads nothing else.
    default:
      return undefined;
  }
};

export function ExternalLink({ url, label }: { url: string; label: string }): JSX.Element {
  const openLink = useContext(ExternalLinkContext);
  const { machineId } = useContext(FileLinkAuthorContext);
  const open = (address: string, where?: "outside"): void => openLink(address, where, machineId);
  return (
    <a
      className="message-link external-link"
      href={url}
      onClick={(event) => {
        event.preventDefault();
        open(url, event.metaKey || event.ctrlKey ? "outside" : undefined);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) {
          return;
        }
        event.preventDefault();
        open(url, "outside");
      }}
      onKeyDown={(event) => {
        if (event.key === " ") {
          event.preventDefault();
          open(url);
        }
      }}
    >
      {label}
    </a>
  );
}
