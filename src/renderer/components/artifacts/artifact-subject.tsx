import { useLayoutEffect, useRef, useState } from "react";
import { SealCheckIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/renderer/lib/i18n";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { versionSigners } from "../../../shared/artifacts";
import type { ArtifactApproval, ChatParticipant } from "../../../shared/types";
import { MemberChipContent, StatusPill, memberChipClassName } from "../members/member-chips";
import { LinkedText } from "../content/markdown-links";
import { useMachineList } from "../chat/use-cli-start-defaults";

// Under the document's header: what the document answers or is about (its
// subject, fixed when it was created), then who signs its current version,
// so a signer sees what they signed under (the User approved this layout on
// 2026-12-19). A subject that only repeats the name is not shown again.

/** The same words as the name, whatever their case and spacing. */
export function subjectRepeatsName(subject: string, name: string): boolean {
  const words = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
  return words(subject) === words(name);
}

export function ArtifactSubject(props: {
  name: string;
  subject?: string;
  approval: ArtifactApproval;
  participants?: ChatParticipant[];
  /** Who signs it stands in a row of its own (SignableRow). */
  hidesSigners?: boolean;
  /** While the document is edited its links open nothing (the edit would go). */
  linksInert?: boolean;
  /** The version on screen, when the User can sign it. */
  sign?: { version: number; isBusy: boolean; onSign: () => void };
}): JSX.Element | null {
  useLocale();
  const { approval, sign } = props;
  const signers = props.hidesSigners ? [] : versionSigners(approval);
  const subject = props.subject && !subjectRepeatsName(props.subject, props.name) ? props.subject.replace(/\n\s*\n+/g, "\n") : undefined;
  const complete = approval.state === "approved";
  const machines = useMachineList();
  if (!subject && signers.length === 0) return null;
  const pill = signers.length > 0 ? (
    <span className="artifact-subject-signed">
      <StatusPill complete={complete}>{t("Signed {signed}/{required}", { signed: signers.filter(({ signed }) => signed).length, required: signers.length })}</StatusPill>
      {sign && (
        <Button type="button" variant="ghost" size="xs" className="border-0 bg-ui-elevated text-ui-text-2 shadow-ui-sm" aria-label={t("Sign v{version}", { version: sign.version })} disabled={sign.isBusy} data-testid="artifact-sign-shortcut" onClick={sign.onSign}>
          <SealCheckIcon aria-hidden />{t("Sign")}
        </Button>
      )}
    </span>
  ) : null;
  const chips = signers.length > 0 ? (
    <span className="member-chips artifact-subject-signers" aria-label={t("Signers")}>
      {signers.map(({ handle, signed }) => {
        return (
          <span key={handle} className={memberChipClassName(signed ? "given" : "waiting")}>
            <MemberChipContent
              handle={handle}
              participants={props.participants}
              machines={machines}
              done={signed}
              name={handle === ARTIFACT_USER_MEMBER ? t("User") : undefined}
            />
          </span>
        );
      })}
    </span>
  ) : null;
  return (
    <section className={`artifact-subject${complete ? " is-complete" : ""}`} aria-label={t("Subject")} data-testid="artifact-subject">
      {subject ? (
        <>
          <div className="artifact-subject-head">
            <span className="artifact-subject-label">{t("Subject")}</span>
            {pill}
          </div>
          <SubjectText text={subject} inert={props.linksInert} />
          {chips && <div className="artifact-subject-row">{chips}</div>}
        </>
      ) : (
        <div className="artifact-subject-row is-only-signers">{chips}{pill}</div>
      )}
    </section>
  );
}

/** The subject in four lines at most, with Show all when it is longer. */
function SubjectText(props: { text: string; inert?: boolean }): JSX.Element {
  useLocale();
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    setExpanded(false);
  }, [props.text]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || expanded) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.text, expanded]);
  return (
    <>
      <p ref={ref} className={`artifact-subject-text${expanded ? " is-expanded" : ""}`}><LinkedText text={props.text} inert={props.inert} /></p>
      {(overflows || expanded) && (
        <button type="button" className="artifact-subject-more" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {t(expanded ? "Show less" : "Show all")}
        </button>
      )}
    </>
  );
}
