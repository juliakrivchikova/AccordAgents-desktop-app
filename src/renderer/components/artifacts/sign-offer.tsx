import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { answerText, sentAnswer } from "../../../shared/decisionCards";
import type { PaperProgress } from "../../../shared/paperProgress";
import { isDraft, versionName } from "../../../shared/paperStatus";
import { ARTIFACT_USER_MEMBER, type ArtifactDecision, type PublishedArtifactReadResult } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { storedValue } from "../../lib/stored-value";
import { useDialogFocus } from "../../lib/use-dialog-focus";
import { SETTLES_MS } from "./paper-change-window";
import { doing, endPaperSteps } from "./paper-steps";

/** Papers remembered; the ones answered longest ago go first. */
const KEPT_MAX = 500;

/** The text she said Not now to, by paper: of the same one she is not asked again. */
const notNow = storedValue<Readonly<Record<string, string>>>("accordagents.papers.notSigned.v1", (kept) => ({ ...(kept ?? {}) as Record<string, string> }));

/** Whether the version on screen, or the one its Draft becomes, is there for the User to sign. */
const isHersToSign = ({ summary: { paper, approval, archivedAt }, version }: PublishedArtifactReadResult): boolean =>
  Boolean(paper?.signable && !archivedAt && approval.requiredSigners.includes(ARTIFACT_USER_MEMBER)) && !version.signatures.some(({ signer }) => signer === ARTIFACT_USER_MEMBER);

/** Whether she sent another answer to a question that had one: "Apply now" sends it with nothing ever waiting. */
const isAnsweredAnew = (before: readonly ArtifactDecision[] = [], now: readonly ArtifactDecision[] = []): boolean => now.some((decision) => {
  const earlier = before.find(({ id }) => id === decision.id);
  const [had, has] = [earlier && sentAnswer(earlier), sentAnswer(decision)];
  return had !== undefined && has !== undefined && answerText(had) !== answerText(has);
});

/** Signs what is on screen; a Draft as the version it comes out as. Why it did not, else nothing. */
async function signWhole({ summary, version }: PublishedArtifactReadResult): Promise<string | undefined> {
  const at = { conversationId: summary.conversationId, artifactId: summary.id };
  let signed = version;
  if (isDraft(summary)) {
    const published = await window.consensus.publishPaper({ ...at, versionEventId: version.versionEventId });
    if (!published.ok) return published.error.message;
    // A version, as a signature, is not taken back: nor is what she did before it.
    endPaperSteps(summary.id);
    if (published.value.lifecycle === "published") signed = published.value.version;
  }
  const result = await window.consensus.signArtifact({ ...at, version: signed.version, versionEventId: signed.versionEventId, contentHash: signed.contentHash });
  if (!result.ok) return result.error.message;
  endPaperSteps(summary.id);
  return undefined;
}

interface SignOfferProps {
  detail: PublishedArtifactReadResult;
  progress: PaperProgress | undefined;
  /** Its newest text is drawn where questions are asked of her, or the editor of it is. */
  isRead: boolean;
  onDone: () => void;
}

/**
 * The User brought a paper to 100% with it before her eyes: she is asked at
 * once whether she signs it (the User, 2027-01-02). One that is there when she
 * opens it asks nothing, nor does one that was there until she began something
 * and gave it up: a comment she deleted unsent, an edit she left.
 */
export const SignOffer = ({ detail, progress, isRead, onDone }: SignOfferProps): JSX.Element | null => {
  useLocale();
  const { summary, version: { contentHash }, decisions } = detail;
  const isHers = isHersToSign(detail);
  const isWhole = progress?.percent === 100;
  const isDone = Boolean(progress?.isDone);
  const [isAsked, setAsked] = useState(false);
  /** What stood here last. `isThere`: it was at 100% as it is, and only what of hers has not gone anywhere came since. */
  const before = useRef<Pick<PublishedArtifactReadResult, "decisions"> & { isThere: boolean; contentHash: string }>();
  /** She got it there, and has not answered yet. */
  const isReached = useRef(false);
  useEffect(() => {
    const was = before.current;
    const wasThere = was ? was.isThere && isDone && was.contentHash === contentHash && !isAnsweredAnew(was.decisions, decisions) : isWhole;
    before.current = isRead ? { isThere: wasThere || isWhole, contentHash, decisions } : undefined;
    if (!isRead || !isHers || !isDone) isReached.current = false;
    else if (isWhole && !wasThere && document.visibilityState !== "hidden") isReached.current = true;
    setAsked(isReached.current && isWhole && notNow.read()[summary.id] !== contentHash);
  }, [isWhole, isDone, isHers, isRead, summary.id, contentHash, decisions]);
  const end = (): void => {
    isReached.current = false;
    setAsked(false);
  };
  const decline = (): void => {
    const { [summary.id]: _, ...others } = notNow.read();
    notNow.write(Object.fromEntries([...Object.entries(others).slice(1 - KEPT_MAX), [summary.id, contentHash]]));
    end();
  };
  return isAsked ? <SignQuestion detail={detail} onDecline={decline} onSigned={end} onDone={onDone} /> : null;
};

interface SignQuestionProps {
  detail: PublishedArtifactReadResult;
  onDecline: () => void;
  onSigned: () => void;
  onDone: () => void;
}

const SignQuestion = ({ detail, onDecline, onSigned, onDone }: SignQuestionProps): JSX.Element => {
  const { summary, version: { version } } = detail;
  const isOfDraft = isDraft(summary);
  const focus = useDialogFocus();
  const [isSigning, setSigning] = useState(false);
  const [problem, setProblem] = useState<string>();
  // The press that locked the last of it may be a double one.
  const isSettled = useDelayedFlag(true, SETTLES_MS);
  const close = (): void => { if (isSettled && !isSigning) onDecline(); };
  const sign = async (): Promise<void> => {
    if (!isSettled) return;
    setSigning(true);
    setProblem(undefined);
    const why = await doing(signWhole(detail).catch(cleanIpcError));
    setProblem(why);
    setSigning(false);
    if (why === undefined) onSigned();
    onDone();
  };
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="settings-delete-dialog" showCloseButton={false} {...focus}>
        <DialogHeader>
          <DialogTitle>{t("Do you want to sign the full paper?")}</DialogTitle>
          <DialogDescription>{summary.name} · {isOfDraft ? t("Draft") : versionName(version, false)}</DialogDescription>
        </DialogHeader>
        {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={isSigning} onClick={close}>{t("Not now")}</Button>
          <Button type="button" size="sm" disabled={isSigning} onClick={() => void sign()}>{t(isOfDraft ? "Publish and sign" : "Sign")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
