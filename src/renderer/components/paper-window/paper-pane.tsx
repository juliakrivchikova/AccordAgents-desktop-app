import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChatCircleIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import { artifactMembersForConversation } from "../../../shared/artifacts";
import type { ArtifactSummary, PaperChat, PaperTab, PaperTabsChange, PaperWindowState, ReadingPlace } from "../../../shared/types";
import { ArtifactDetailView } from "../artifacts/artifact-detail";
import { ArtifactErrorBanner } from "../artifacts/artifact-error-banner";
import { AccessArtifactForm } from "../artifacts/artifact-forms";
import { ArtifactSubject } from "../artifacts/artifact-subject";
import { ArtifactDraftInbox } from "../artifacts/draft-inbox";
import { PaperSearch } from "../artifacts/paper-search";
import { PaperStatusPill, shownApproval, shownStatus } from "../artifacts/paper-status";
import { goToPlace, readingPlaceIn } from "../artifacts/reading-place";
import { RenameRow } from "../artifacts/rename-row";
import { SignableRow } from "../artifacts/signable-row";
import { useArtifactAccessDismiss } from "../artifacts/use-artifact-access-dismiss";
import { useOpenPaper } from "../artifacts/use-open-paper";
import { endSpeaking } from "../chat/speaking-field";
import { PaperSendBar } from "../comments/paper-send-bar";
import { IconButton } from "../primitives";
import { openTaskChat } from "../tasks/open-task-chat";
import { PaperTabView } from "./paper-tab-view";
import { useUnsent, waitsForUser } from "./paper-tab-state";

interface PaperPaneProps {
  tab: PaperTab;
  /** Where its tab is drawn. */
  slot: HTMLElement | null;
  isActive: boolean;
  isAlone: boolean;
  others: PaperWindowState["others"];
  chat: PaperChat;
  summary: ArtifactSummary | undefined;
  takeFocus: (seq: number) => boolean;
  /** Under the width that two texts side by side need. */
  isNarrow: boolean;
  change: (change: PaperTabsChange) => void;
  /** Tells where it is read, when it is asked. */
  onPlace: (artifactId: string, read: (() => ReadingPlace | undefined) | undefined) => void;
}

/** One paper of the window: its tab, its rows of buttons, its text, and what of hers on it is not sent. Behind another tab it stays as it was left. */
export const PaperPane = ({ tab, slot, isActive, isAlone, others, chat, summary, takeFocus, isNarrow, change, onPlace }: PaperPaneProps): JSX.Element => {
  useLocale();
  const { conversationId, artifactId, place } = tab;
  const focus = tab.focus && { artifactId, ...tab.focus };
  const area = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [acts, setActs] = useState<HTMLSpanElement | null>(null);
  const paper = useOpenPaper({ conversationId, selectedId: artifactId, summary, focus, takeFocus, area, isHidden: !isActive, comparesAll: true });
  const { detail, publishedDetail, accessOpen, setAccessOpen, selectedDraft, signVersion, busy, diffBusy } = paper;
  const participants = chat.metadata.participants ?? [];
  useArtifactAccessDismiss({ accessOpen, panelRef: area, accessButtonRef: menuButton, setAccessOpen });
  const isUnsent = useUnsent(conversationId, artifactId) || paper.edit !== undefined;

  const name = detail?.summary.name ?? summary?.name ?? tab.name;
  useEffect(() => { if (name && name !== tab.name) change({ type: "name", artifactId, name }); }, [name, tab.name, artifactId, change]);

  // Where it was read before it came into this window, once its text is there.
  const wanted = useRef(place);
  useLayoutEffect(() => {
    if (wanted.current && publishedDetail && goToPlace(area.current, wanted.current)) wanted.current = undefined;
  });
  useEffect(() => {
    onPlace(artifactId, () => wanted.current ?? readingPlaceIn(area.current));
    return () => onPlace(artifactId, undefined);
  }, [artifactId, onPlace]);

  // Behind another tab nobody sees the microphone is on: her words so far go where she said them.
  useEffect(() => (isActive ? () => void endSpeaking() : undefined), [isActive]);

  const status = publishedDetail && !selectedDraft && shownStatus(publishedDetail);
  const signable = detail?.summary.paper && (
    <SignableRow size={isNarrow ? "xs" : "sm"} signable={detail.summary.paper.signable} hasText={detail.lifecycle !== "collecting_drafts"} approval={shownApproval(detail)} participants={participants}
      onChange={paper.setSignable} busy={busy} onSign={signVersion === undefined ? undefined : paper.submitSign} />
  );
  const openChat = (): void => void openTaskChat({ conversationId });
  return (
    <section className="paper-pane" data-hidden={!isActive || undefined} aria-hidden={!isActive || undefined} {...(isActive ? {} : { inert: "" })} aria-label={name} data-testid="paper-pane">
      {slot && createPortal(
        <PaperTabView name={name} isActive={isActive} waits={waitsForUser(summary)} isUnsent={isUnsent} paper={paper} menuButton={menuButton} others={others} isAlone={isAlone} artifactId={artifactId} change={change} placeNow={() => readingPlaceIn(area.current)} />,
        slot
      )}
      <div ref={area} className="paper-pane-body">
        <header className="paper-head">
          {paper.renaming ? <RenameRow paper={paper} /> : (
            <>
              {status && <PaperStatusPill status={status} />}
              {paper.titleTag && <span className="artifact-title-tag">{paper.titleTag}</span>}
              {!isNarrow && signable}
            </>
          )}
          <span className="paper-acts">
            <span ref={setActs} className="contents" />
            <i aria-hidden />
            {isNarrow ? <IconButton icon={ChatCircleIcon} label={t("Open chat")} tooltip={t("Open chat")} onClick={openChat} />
              : <Button type="button" variant="ghost" size="sm" className="text-ui-text-2" onClick={openChat}><ChatCircleIcon aria-hidden /> {t("Open chat")}</Button>}
          </span>
        </header>
        {isNarrow && signable}
        {detail && (
          <ArtifactSubject name={detail.summary.name} subject={detail.subject} approval={detail.summary.approval} participants={participants} hidesSigners={Boolean(detail.summary.paper)} linksInert={paper.mode !== "view"}
            sign={signVersion === undefined ? undefined : { version: signVersion, isBusy: busy || diffBusy, onSign: paper.submitSign }} />
        )}
        {accessOpen && detail && (
          <AccessArtifactForm summary={detail.summary} members={artifactMembersForConversation(chat)} drafts={detail.lifecycle === "collecting_drafts" ? detail.drafts : paper.drafts}
            requiredDraftAuthors={detail.lifecycle === "collecting_drafts" ? detail.requiredDraftAuthors : []} readOnly={paper.isArchived} busy={busy} onSubmit={paper.submitAccess} />
        )}
        {paper.error && <ArtifactErrorBanner error={paper.error} staleCurrent={paper.staleCurrent} onRedo={paper.redoOn} />}
        {isActive && <PaperSearch panel={area} />}
        {!detail ? <div className="artifacts-panel-body artifacts-empty">{!paper.error && <Delayed>{t("Loading paper…")}</Delayed>}</div>
          : !publishedDetail ? <ArtifactDraftInbox detail={detail as Exclude<typeof detail, { lifecycle: "published" }>} selectedDraftId={selectedDraft?.id} />
            : <ArtifactDetailView detail={publishedDetail} {...paper.text} isAskedElsewhere={!isActive} wide={{ acts, isNarrow }} />}
        <PaperSendBar artifactId={artifactId} summary={summary} />
      </div>
    </section>
  );
};
