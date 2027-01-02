import { useContext, useEffect, useState } from "react";
import { SealCheckIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import type { AskedSignature } from "../../../shared/awaitingItems";
import { normalizeArtifactMember } from "../../../shared/artifacts";
import { ALLOWED_CHANGE_NOTE } from "../../../shared/lockedChange";
import type { ArtifactResult, ArtifactSummary, ArtifactVersionMeta, ChatParticipant } from "../../../shared/types";
import { t, tMessage, tOwn, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { avatarForChatParticipant } from "../chat/chat-avatars";
import { ChatMemberMark } from "../chat/chat-member-mark";
import { participantProviderLabel } from "../chat/chat-conversation-data";
import { useSessionsViewLabel } from "../chat/chat-sessions-links";
import { ChatTime } from "../chat/chat-time";
import { avatarForParticipant } from "../avatar/avatar";
import { ArtifactLink } from "../content/markdown-links";
import { chatParticipantReference } from "../conversation/conversation-display";
import { useOpenPaper } from "./open-paper";
import { ArtifactsContext } from "./artifacts-context";

interface SignCardProps {
  sign: AskedSignature;
  /** The chat it is asked in; the paper's own, unless it says another. */
  conversationId: string;
}

type SignedVersion = Pick<ArtifactVersionMeta, "version" | "versionEventId" | "contentHash" | "note">;

/** What came out since the version she signed last, oldest first and the one to sign last; before her first signature, that one alone. */
export function versionsToSign(history: readonly ArtifactVersionMeta[], asked: number, signedLast: number | undefined): SignedVersion[] {
  return history.filter(({ version, draft }) => !draft && version <= asked && (signedLast === undefined ? version === asked : version > signedLast)).sort((left, right) => left.version - right.version);
}

/**
 * A member asks the User to sign a version (the User, 2027-01-01): the paper,
 * which its name opens, what its versions since her last signature say of
 * themselves, and Not now and Sign. On a task it is a row that opens the paper
 * (TaskPaperRows).
 */
export const PaperSignBlock = ({ sign, conversationId: chatId }: SignCardProps): JSX.Element => {
  useLocale();
  const openPaper = useOpenPaper();
  const { artifactId, name, conversationId = chatId, request } = sign;
  const known = useContext(ArtifactsContext)?.byId.get(artifactId);
  const [versions, setVersions] = useState<readonly SignedVersion[]>([]);
  const [acting, setActing] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let isGone = false;
    void window.consensus.readArtifact({ conversationId, artifactId, includeHistory: true }).then((read) => {
      if (isGone || !read.ok || read.value.lifecycle !== "published") return;
      const { history = [], summary } = read.value;
      setVersions(versionsToSign(history, request.version, summary.paper?.signedByUser?.version));
    }).catch(() => undefined);
    return () => { isGone = true; };
    // A new request is a new card; the paper's own changes reach it with its summary.
  }, [conversationId, artifactId, request.id, request.version, known]);
  const act = async (answer: () => Promise<ArtifactResult<ArtifactSummary>>): Promise<void> => {
    setActing(true);
    setProblem(undefined);
    const why = await answer().then((result) => (result.ok ? undefined : result.error.message), cleanIpcError);
    setProblem(why);
    // Taken, the card goes with the next update of the paper: it is not pressed twice.
    if (why !== undefined) setActing(false);
  };
  const signed = versions.find(({ version }) => version === request.version);
  const noted = versions.filter(({ note }) => note?.trim());
  return (
    <div className="paper-sign" data-testid="paper-sign-card">
      <p className="paper-sign-title">
        <ArtifactLink artifactId={artifactId} label={name} onOpen={() => openPaper({ artifactId, conversationId: sign.conversationId }, { version: request.version })} />
        <span>{`v${request.version}`}</span>
      </p>
      {noted.length > 0 && (
        <dl className="paper-sign-notes">
          {noted.map(({ version, note }) => (
            <div key={version}>
              {versions.length > 1 && <dt>{`v${version}`}</dt>}
              <dd>{tOwn(note!, ALLOWED_CHANGE_NOTE)}</dd>
            </div>
          ))}
        </dl>
      )}
      {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
      <div className="paper-sign-actions">
        <Button type="button" variant="outline" size="sm" className="bg-transparent" disabled={acting}
          onClick={() => void act(() => window.consensus.declinePaperSignature({ conversationId, artifactId, requestId: request.id }))}>{t("Not now")}</Button>
        <Button type="button" size="sm" disabled={acting}
          onClick={() => void act(() => window.consensus.signArtifact({ conversationId, artifactId, version: request.version, versionEventId: request.versionEventId ?? signed?.versionEventId, contentHash: signed?.contentHash }))}>
          <SealCheckIcon aria-hidden />{t("Sign")}
        </Button>
      </div>
    </div>
  );
};

/** The same above the composer, under who asks. */
export const PaperSignCard = ({ participants, ...props }: SignCardProps & { participants: readonly ChatParticipant[] }): JSX.Element => {
  useLocale();
  const { by, at } = props.sign.request;
  const member = participants.find(({ handle }) => normalizeArtifactMember(handle) === by);
  const label = chatParticipantReference(member?.handle ?? by);
  const name = useSessionsViewLabel()(label);
  return (
    <section className="chat-app-tool-approval-card" aria-label={t("Signature")} tabIndex={-1}>
      <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={member ? avatarForChatParticipant(member, label) : avatarForParticipant(label)} member={member} />
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          {name && <strong>{name}</strong>}
          {member && <span className="message-provider">{participantProviderLabel(member.kind, member.hostLabel)}</span>}
          <ChatTime className="message-when" at={at} />
        </div>
        <div className="chat-app-tool-approval-panel"><PaperSignBlock {...props} /></div>
      </div>
    </section>
  );
};
