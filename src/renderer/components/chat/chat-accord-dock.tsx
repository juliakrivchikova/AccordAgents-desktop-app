import { Fragment, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { CheckIcon, CaretDownIcon, CaretRightIcon, XIcon } from "@phosphor-icons/react";
import {
  accordProgressNoteHead, accordProgressStages, accordProgressStatus, type AccordStage, type AccordStepState
} from "../../../shared/accordProgress";
import type { AccordLaunchCard } from "../../../shared/accordLaunchCard";
import type { MachineListResult } from "../../../shared/machineLink";
import type { ChatParticipant } from "../../../shared/types";
import type { DockedAccord } from "./use-accord-progress";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { IconButton } from "../primitives";
import { t, useLocale } from "@/renderer/lib/i18n";
import { AccordMergeIcon } from "./accord-merge-icon";
import {
  accordDockClosing, accordDockFolded, accordDockVersion, setAccordDockClosing, setAccordDockFolded, subscribeAccordDock
} from "./accord-dock-store";
import { useChatSessionsLinks, useSessionsViewText } from "./chat-sessions-links";
import { MemberChipContent, MemberChipName, StatusPill, memberChipClassName, memberHandleKey } from "../members/member-chips";
import { useMachineList } from "./use-cli-start-defaults";

// The chat's newest Accord, pinned above the composer (the User, 2026-11-08):
// where it stands, with every member's draft and signature, the current
// version's note and Open for the whole document. Its head folds it into one
// line (this device's own choice, accord-dock-store.ts). Its cross folds it
// into a line at the end of the chat as it stands then, on every device (the
// User, 2026-11-16): the line opens the same card there, and its cross folds
// it back (ChatAccordClosedLine). In the sessions view (docs/main-session.md)
// the card is in the right panel (ChatAccordPanel) and above the composer
// stays one line that opens it there (the User, 2026-11-20).

/** Folded, for the Accord the dock shows, and whether its cross was just
 *  pressed here: a newer Accord in the chat shows again, unfolded. */
function useDockChoice(launchId: string) {
  useSyncExternalStore(subscribeAccordDock, accordDockVersion);
  return {
    closing: accordDockClosing(launchId),
    folded: accordDockFolded(launchId),
    setFolded: (folded: boolean) => setAccordDockFolded(launchId, folded)
  };
}

function StageMark(props: { state: AccordStepState }): JSX.Element {
  return (
    <span className={`chat-accord-progress-mark is-${props.state}`} aria-hidden="true">
      {props.state === "done" && <CheckIcon size={12} />}
    </span>
  );
}

/** The main session in the sessions view, which the card's head names by
 *  nothing (it is the session the card is in). */
function useIsUnnamedMain(): (handle: string) => boolean {
  const links = useChatSessionsLinks();
  return (handle) => Boolean(links?.mainHandle) && memberHandleKey(handle) === links?.mainHandle?.toLowerCase();
}

/** What a click on a stage opens: a member's draft, the published version. */
interface StageOpeners {
  draft?: (handle: string) => void;
  version?: () => void;
}

function Stage(props: { stage: AccordStage; participants?: ChatParticipant[]; machines: MachineListResult; open: StageOpeners }): JSX.Element {
  useLocale();
  const { stage, open } = props;
  const detail = useSessionsViewText()(t(stage.detail ?? ""));
  const openVersion = stage.key === "publish" ? open.version : undefined;
  return (
    <li className={`chat-accord-progress-stage is-${stage.state}`}>
      <StageMark state={stage.state} />
      <span className="chat-accord-progress-stage-text">
        {openVersion
          ? <button type="button" className="chat-accord-progress-label is-link" onClick={openVersion}><span className="sr-only">{`${t("Open")} `}</span>{t(stage.label)}</button>
          : <span className="chat-accord-progress-label">{t(stage.label)}</span>}
        {detail && <span className="chat-accord-progress-detail">{detail}</span>}
        {stage.members.length > 0 && (
          <span className="member-chips">
            {stage.members.map((member) => {
              const className = memberChipClassName(member.given ? "given" : member.waiting ? "waiting" : undefined);
              const content = (
                <MemberChipContent handle={member.handle} participants={props.participants} machines={props.machines} done={member.given} />
              );
              // A submitted draft opens in the document's panel (the User, 2026-11-26).
              const openDraft = stage.key === "drafts" && member.given ? open.draft : undefined;
              return openDraft
                ? (
                  <button key={member.handle} type="button" className={`${className} is-link`} onClick={() => openDraft(member.handle)}>
                    <span className="sr-only">{`${t("Open the draft of")} `}</span>
                    {content}
                  </button>
                )
                : <span key={member.handle} className={className}>{content}</span>;
            })}
          </span>
        )}
      </span>
    </li>
  );
}

/** The Accord's name: its document's, as the artifacts know it now, or as
 *  its newest note gave it; before the document, what its launch asks. */
export function accordDisplayTitle(
  artifacts: { byId: ReadonlyMap<string, { name: string }> } | undefined,
  progress: Pick<DockedAccord["progress"], "artifactId" | "title">
): string {
  const document = progress.artifactId ? artifacts?.byId.get(progress.artifactId) : undefined;
  return document?.name ?? progress.title;
}

/** The Accord's card: its head (which folds it into one line), its stages
 *  and the current version's note with Open. Pinned above the composer,
 *  opened from the line a closed Accord left in the chat, and whole in the
 *  sessions view's right panel (no fold, no cross there). */
export function ChatAccordCard(props: {
  launch: DockedAccord;
  participants?: ChatParticipant[];
  folded: boolean;
  onToggleFold?: () => void;
  closeLabel?: string;
  onClose?: () => void;
}): JSX.Element {
  useLocale();
  const { progress } = props.launch;
  const artifacts = useContext(ArtifactsContext);
  const title = accordDisplayTitle(artifacts, progress);
  const { version, artifactId } = progress;
  const folded = props.folded;
  const appText = useSessionsViewText();
  const machines = useMachineList();
  // A member's draft and the published version open in the document's panel
  // (the User, 2026-11-26).
  const open: StageOpeners = artifacts && artifactId
    ? {
        draft: (handle) => artifacts.openArtifact(artifactId, { draftAuthor: handle }),
        ...(version ? { version: () => artifacts.openArtifact(artifactId, { version: version.number }) } : {})
      }
    : {};
  return (
    <section
      className={`chat-accord-dock${progress.reached ? " is-reached" : ""}${folded ? " is-folded" : ""}`}
      aria-label={t("Accord")}
      data-testid="chat-accord-dock"
    >
      <div className="chat-accord-dock-head">
        {props.onToggleFold ? (
          <button
            type="button"
            className="chat-accord-dock-toggle"
            aria-expanded={!folded}
            title={folded ? t("Show the Accord's steps") : t("Fold into one line")}
            onClick={props.onToggleFold}
          >
            <AccordHeading launch={props.launch} title={title} folded={folded} participants={props.participants} machines={machines} />
            <CaretDownIcon className="chat-accord-dock-chevron" size={16} aria-hidden="true" />
          </button>
        ) : (
          <div className="chat-accord-dock-toggle is-static">
            <AccordHeading launch={props.launch} title={title} folded={folded} participants={props.participants} machines={machines} />
          </div>
        )}
        {props.onClose && (
          <IconButton className="chat-accord-dock-close" size="xs" label={props.closeLabel ?? t("Close")} icon={XIcon} onClick={props.onClose} />
        )}
      </div>
      {!folded && (
        <>
          <ol className="chat-accord-progress-stages" aria-label={t("Accord progress")}>
            {accordProgressStages(progress).map((stage) => <Stage key={stage.key} stage={stage} participants={props.participants} machines={machines} open={open} />)}
          </ol>
          {version && artifactId && (
            <div className="chat-accord-progress-note">
              <span className="chat-accord-progress-note-text">
                <span className="chat-accord-progress-note-head">{appText(t(accordProgressNoteHead(version)))}</span>
                {version.note && <span className="chat-accord-progress-note-body">{version.note}</span>}
              </span>
              <button
                type="button"
                className="chat-accord-progress-open"
                title={t('Open "{title}"', { title })}
                onClick={() => artifacts?.openArtifact(artifactId)}
              >
                {t("Open")}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** " · led by X · with Y, Z": the main session in the sessions view is
 *  left out (named by nothing there). */
function AccordHeadingPeople(props: { card: AccordLaunchCard; participants?: ChatParticipant[]; machines: MachineListResult }): JSX.Element {
  useLocale();
  const unnamed = useIsUnnamedMain();
  const { card } = props;
  const members = card.members.filter((handle) => !unnamed(handle));
  const name = (handle: string): JSX.Element => <MemberChipName handle={handle} participants={props.participants} machines={props.machines} />;
  return (
    <>
      {!unnamed(card.facilitator) && <> · {t("led by")} {name(card.facilitator)}</>}
      {members.length > 0 && (
        <> · {t("with")} {members.map((handle, index) => <Fragment key={handle}>{index > 0 && ", "}{name(handle)}</Fragment>)}</>
      )}
    </>
  );
}

function AccordHeading(props: {
  launch: DockedAccord;
  title: string;
  folded: boolean;
  participants?: ChatParticipant[];
  machines: MachineListResult;
}): JSX.Element {
  useLocale();
  const { card, progress, unsure } = props.launch;
  return (
    <>
      <span className="chat-accord-dock-icon" aria-hidden="true">
        <AccordMergeIcon className="chat-accord-dock-glyph" />
      </span>
      <span className="chat-accord-dock-heading">
        <span className="chat-accord-dock-title">{props.title}</span>
        {!props.folded && (
          <span className="chat-accord-dock-meta">
            <span className="chat-accord-dock-kind">{t("Accord")}</span>
            <AccordHeadingPeople card={card} participants={props.participants} machines={props.machines} />
          </span>
        )}
      </span>
      {!unsure && <StatusPill complete={progress.reached}>{t(accordProgressStatus(progress))}</StatusPill>}
    </>
  );
}

/** An Accord in one line: "Accord · its name · where it stands ›". Above the
 *  composer in the sessions view, and at the top of its members panel; it
 *  opens the Accord in the right panel. */
export function ChatAccordRow(props: { launch: DockedAccord; open?: boolean; plain?: boolean; testId: string; onOpen: () => void }): JSX.Element {
  useLocale();
  const artifacts = useContext(ArtifactsContext);
  const title = accordDisplayTitle(artifacts, props.launch.progress);
  const status = t(accordProgressStatus(props.launch.progress));
  return (
    <button
      type="button"
      className="chat-accord-row"
      aria-pressed={props.open}
      title={t('Open the Accord "{title}"', { title })}
      data-testid={props.testId}
      data-launch-id={props.launch.launchId}
      onClick={props.onOpen}
    >
      <AccordMergeIcon className="chat-accord-row-glyph" />
      <span className="chat-accord-row-kind">{t("Accord")}</span>
      <span className="chat-accord-row-title">{title}</span>
      {!props.launch.unsure && <span className="chat-accord-row-status">{props.plain ? status.replace(/ · /g, ", ") : status}</span>}
      <CaretRightIcon className="chat-accord-row-chevron" size={14} aria-hidden="true" />
    </button>
  );
}

export function ChatAccordDock(props: {
  conversationId: string;
  launch: DockedAccord;
  participants?: ChatParticipant[];
  /** The sessions view: one line that opens the Accord in the right panel. */
  onOpenInPanel?: (launchId: string) => void;
  panelOpen?: boolean;
}): JSX.Element | null {
  useLocale();
  const { launch } = props;
  const choice = useDockChoice(launch.launchId);
  const artifacts = useContext(ArtifactsContext);
  if (choice.closing) {
    return null;
  }
  async function close(): Promise<void> {
    // Gone from above the composer at once; its line and the chat's record
    // of it come with the chat.
    setAccordDockClosing(launch.launchId, true);
    try {
      await window.consensus.closeAccordCard({
        conversationId: props.conversationId,
        launchMessageId: launch.launchId,
        title: accordDisplayTitle(artifacts, launch.progress)
      });
    } catch {
      // Not written: the card stays where it was, for another try.
      setAccordDockClosing(launch.launchId, false);
    }
  }
  if (props.onOpenInPanel) {
    const open = props.onOpenInPanel;
    return (
      <div className="chat-accord-strip" aria-label={t("Accord")} data-testid="chat-accord-strip">
        <ChatAccordRow launch={launch} open={props.panelOpen} testId="chat-accord-strip-open" onOpen={() => open(launch.launchId)} />
        <IconButton className="chat-accord-dock-close" size="xs" label={t("Close")} icon={XIcon} onClick={() => void close()} />
      </div>
    );
  }
  return (
    <ChatAccordCard
      launch={launch}
      participants={props.participants}
      folded={choice.folded}
      onToggleFold={() => choice.setFolded(!choice.folded)}
      closeLabel={t("Close")}
      onClose={() => void close()}
    />
  );
}

/** Where the pinned Accord goes, between the timeline and the composer. The
 *  timeline's own floating controls (`children`, the jump to the latest
 *  message) keep to the timeline, just above the card. */
export function ChatAccordDockSlot(props: {
  docked?: DockedAccord;
  conversationId: string;
  participants?: ChatParticipant[];
  /** The reader is at the latest message: keep her there as the card's
   *  height changes (it appears, folds, grows a stage). */
  keepAtLatest?: () => void;
  /** The sessions view: the pinned card is one line opening the right panel. */
  onOpenInPanel?: (launchId: string) => void;
  panelLaunchId?: string;
  children?: ReactNode;
}): JSX.Element {
  const wrapRef = useRef<HTMLDivElement>(null);
  const keepAtLatest = useRef(props.keepAtLatest);
  keepAtLatest.current = props.keepAtLatest;
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return undefined;
    let height = wrap.offsetHeight;
    // It just appeared above the composer: the timeline got shorter.
    keepAtLatest.current?.();
    const observer = new ResizeObserver(() => {
      if (wrap.offsetHeight === height) return;
      height = wrap.offsetHeight;
      keepAtLatest.current?.();
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [Boolean(props.docked)]);
  if (!props.docked) {
    return <>{props.children}</>;
  }
  return (
    <div className="chat-accord-dock-wrap" ref={wrapRef}>
      {props.children}
      <ChatAccordDock
        key={props.docked.launchId}
        conversationId={props.conversationId}
        launch={props.docked}
        participants={props.participants}
        onOpenInPanel={props.onOpenInPanel}
        panelOpen={props.panelLaunchId === props.docked.launchId}
      />
    </div>
  );
}
