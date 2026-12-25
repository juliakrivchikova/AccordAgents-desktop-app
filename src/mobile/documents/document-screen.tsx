import { FileDashedIcon, FileXIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { Body, Header } from "../app/screen";
import { useNames } from "../app/use-names";
import { useStore } from "../data/store";
import { useRead } from "../data/use-read";
import { Button } from "../kit/button";
import { Disclosure } from "../kit/disclosure";
import { Sheet } from "../kit/sheet";
import { Empty, Loading, StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { isUnreached } from "../protocol/failures";
import { wordsIn } from "../view/names";
import { Contributors } from "./contributors";
import { DocumentText } from "./document-text";
import { DocumentVersions, versionsOf } from "./document-versions";
import { LinkedText } from "./linked-text";
import { readDocument, type FoundDocument } from "./read-document";

/** One document to read: its current version, which it follows, and the earlier ones. It is written and signed on the computer. */
export const DocumentScreen = ({ chatId, documentId }: { chatId: string; documentId: string }): JSX.Element => {
  const nav = useNav();
  const phone = usePhone();
  const names = useNames();
  const chat = useStore(phone.chat);
  const known = useStore(phone.documents, ({ names }) => names[documentId]);
  // A new rationale leaves no note, but it changes the chat on the server as a noted change does.
  const chatReadAt = useStore(phone.data.opened, (opened) => opened[chatId]?.page?.askedAt);
  const { found, load, read, isRefreshing } = useRead<FoundDocument | "gone">((held) => readDocument(phone.server, documentId, held), chatReadAt);
  if (!chat || !found || found === "gone") {
    const missing = found === "gone" ? <Empty icon={FileXIcon} title="This document is no longer on your server." note="Its text cannot be read here any more." action={<Button onClick={nav.back}>Back</Button>} />
      : load.state === "failed" ? <Empty title="Could not open it" note={load.failure.reason} action={<Button onClick={read}>Try again</Button>} />
        : <Loading label="Loading document" />;
    return (
      <>
        <Header title={known ?? "Document"} />
        <Body>{missing}</Body>
        <Layer name="document-versions">{() => <Sheet title="Versions">{missing}</Sheet>}</Layer>
      </>
    );
  }
  const { reading, content, state } = found;
  const versions = versionsOf(state, names);
  const failure = load.state === "failed" && !isUnreached(load.failure) ? { text: "Could not refresh", onRetry: read } : undefined;
  return (
    <>
      <Header title={reading.name} detail={wordsIn(names, reading.status)} failure={failure} refreshing={isRefreshing}
        tools={versions.length > 1 && <Button variant="text" aria-label={`Version ${versions[0]!.number}, all versions`} onClick={() => nav.show({ name: "document-versions" })}>v{versions[0]!.number}</Button>} />
      <Body onRefresh={read} refreshing={isRefreshing}>
        <div className="flex flex-col gap-4 px-4 py-3">
          <About document={found} chat={chat} />
          {content === undefined
            ? <Empty icon={FileDashedIcon} title="Drafts are being collected" note="The document appears once it is published." />
            : <DocumentText text={content} chatId={chatId} />}
          {reading.rationale && (
            <section className="border-t border-ui-border pt-3">
              <h2 className="pb-1 text-heading">Details{reading.asksSignatures && <span className="font-normal text-ui-text-2"> (not signed)</span>}</h2>
              <DocumentText text={reading.rationale} chatId={chatId} />
            </section>
          )}
        </div>
      </Body>
      <DocumentVersions documentId={documentId} chatId={chatId} versions={versions} />
    </>
  );
};

const asWords = (text: string): string => text.trim().replace(/\s+/g, " ");
/** A longer subject begins folded: the document itself is what she came for. */
const SHORT_SUBJECT_CHARS = 160;

/** What it is about, unless that only repeats its name, and who signs the current version. */
const About = ({ document: { reading: { name, subject = "", signers } }, chat }: { document: FoundDocument; chat: Chat }): JSX.Element | null => {
  const [open, setOpen] = useState(subject.length <= SHORT_SUBJECT_CHARS);
  const hasSubject = subject !== "" && asWords(subject).toLowerCase() !== asWords(name).toLowerCase();
  const signed = signers.filter((signer) => signer.signed).length;
  if (!hasSubject && signers.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-b border-ui-border pb-3">
      {hasSubject && (
        <div>
          <Disclosure open={open} onToggle={() => setOpen(!open)} label={<><span className="shrink-0">Subject</span>{!open && <span dir="auto" className="min-w-0 truncate font-normal">{asWords(subject)}</span>}</>}>
            <p dir="auto" className="whitespace-pre-wrap text-note wrap-anywhere"><LinkedText text={subject} chatId={chat.id} /></p>
          </Disclosure>
        </div>
      )}
      {signers.length > 0 && (
        <>
          <StatusLine tone={signed === signers.length ? "success" : "quiet"}>Signed {signed}/{signers.length}</StatusLine>
          <Contributors chat={chat} label="Signed" complete={signed === signers.length} members={signers.map((signer) => ({ handle: signer.handle, given: signer.signed }))} />
        </>
      )}
    </div>
  );
};
