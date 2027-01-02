import { useEffect, useRef, useState } from "react";
import { SealCheckIcon, EyeIcon, PencilSimpleIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { normalizeArtifactMember, versionSigners } from "../../../shared/artifacts";
import { isDraft } from "../../../shared/paperStatus";
import { artifactMemberText } from "./artifact-detail";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import type { ArtifactDraftView, ArtifactSummary } from "../../../shared/types";
import { endSpeaking, useFieldDictation, useSendSpoken } from "../chat/speaking-field";
import { SpeechToTextButton } from "../chat/speech-to-text-button";
import { AppSelect, ResizableTextarea } from "../primitives";
import { PaperText } from "./decision-card";

export interface ArtifactCreateValues {
  name: string;
  content: string;
  contributors: string[];
  requiredSigners: string[];
  labels: string[];
}

export interface ArtifactAccessValues {
  owner?: string;
  contributors?: string[];
  requiredSigners?: string[];
  labels?: string[];
}

export function splitMemberList(value: string): string[] {
  return value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

function ArtifactMarkdownEditor(props: {
  id: string;
  label: string;
  value: string;
  rows: number;
  placeholder?: string;
  onChange: (value: string) => void;
}): JSX.Element {
  useLocale();
  const [preview, setPreview] = useState(false);
  const trimmedValue = props.value.trim();
  const field = useRef<HTMLTextAreaElement>(null);
  const dictation = useFieldDictation({ names: [props.id], field, value: props.value, onChange: props.onChange });
  return (
    <div className="artifact-content-editor">
      <div className="artifact-content-editor-head">
        <label className="artifact-content-editor-label" htmlFor={props.id}>{props.label}</label>
        {!preview && <SpeechToTextButton dictation={dictation} />}
        <span className="artifact-content-preview-toggle" aria-label={t("Paper content editor mode")}>
          <button type="button" className={preview ? "is-selected" : ""} onClick={() => { void endSpeaking(props.id); setPreview(true); }}>
            <EyeIcon size={14} aria-hidden /> {t("Preview")}
          </button>
          <button type="button" className={!preview ? "is-selected" : ""} onClick={() => setPreview(false)}>
            <PencilSimpleIcon size={14} aria-hidden /> {t("Edit")}
          </button>
        </span>
      </div>
      {preview && (
        <div className="artifact-content-preview markdown-preview">
          {trimmedValue ? <PaperText content={trimmedValue} /> : <span>{t("Nothing to preview yet.")}</span>}
        </div>
      )}
      <ResizableTextarea
        ref={field}
        id={props.id}
        className="artifact-content-editor-textarea"
        hidden={preview}
        value={props.value}
        rows={props.rows}
        maxHeight={420}
        placeholder={props.placeholder ? props.placeholder : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </div>
  );
}

const CREATE_CONTENT = "artifact-create-content";

export function CreateArtifactForm(props: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (values: ArtifactCreateValues) => void;
}): JSX.Element {
  useLocale();
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [contributors, setContributors] = useState("");
  const [signers, setSigners] = useState("");
  const [labels, setLabels] = useState("");
  const create = useSendSpoken(CREATE_CONTENT, () => {
    if (!content) return;
    props.onSubmit({ name, content, contributors: splitMemberList(contributors), requiredSigners: splitMemberList(signers), labels: splitMemberList(labels) });
  });
  return (
    <div className="artifacts-panel-body artifact-form">
      <label>{t("Name")}<input value={name} onChange={(event) => setName(event.target.value)} placeholder={t("Release plan, QA cases, Todo list — any name")} /></label>
      <ArtifactMarkdownEditor
        id={CREATE_CONTENT}
        label={t("Content")}
        value={content}
        rows={12}
        placeholder={t("Free-form Markdown")}
        onChange={setContent}
      />
      <label>{t("Contributors")} <span className="artifact-hint">{t("comma-separated members; you own it either way")}</span>
        <input value={contributors} onChange={(event) => setContributors(event.target.value)} placeholder="gera, codex" />
      </label>
      <label>{t("Required signers")} <span className="artifact-hint">{t("only they can sign; all must sign the current version for full approval")}</span>
        <input value={signers} onChange={(event) => setSigners(event.target.value)} placeholder="user, gera" />
      </label>
      <label>{t("Labels")} <span className="artifact-hint">{t("optional, free-form")}</span>
        <input value={labels} onChange={(event) => setLabels(event.target.value)} placeholder="plan, v1" />
      </label>
      <div className="artifact-form-actions">
        <button type="button" className="artifact-secondary-action" onClick={props.onCancel}>{t("Cancel")}</button>
        <button
          type="button"
          className="artifact-primary-action"
          disabled={props.busy || !name.trim() || !(content || create.isSpeaking)}
          onClick={create.send}
        >
          {t("Create")}
        </button>
      </div>
    </div>
  );
}

interface ArtifactMemberStatus {
  text: string;
  done: boolean;
}

// Who has handed in a draft and who has signed the current version, per member.
export function artifactMemberStatuses(
  member: string,
  summary: ArtifactSummary,
  drafts: ArtifactDraftView[],
  requiredDraftAuthors: string[]
): ArtifactMemberStatus[] {
  const statuses: ArtifactMemberStatus[] = [];
  const own = drafts.filter((draft) => normalizeArtifactMember(draft.author) === member);
  if (own.some((draft) => draft.state === "submitted")) {
    statuses.push({ text: t("Proposal submitted"), done: true });
  } else if (own.some((draft) => draft.state === "editing")) {
    statuses.push({ text: t("Proposal in progress"), done: false });
  } else if (own.some((draft) => draft.state === "withdrawn")) {
    statuses.push({ text: t("Proposal withdrawn"), done: false });
  } else if (requiredDraftAuthors.map(normalizeArtifactMember).includes(member)) {
    statuses.push({ text: t("No proposal yet"), done: false });
  }
  if (summary.lifecycle === "published") {
    const signer = versionSigners(summary.approval).find(({ handle }) => normalizeArtifactMember(handle) === member);
    if (signer && !isDraft(summary)) statuses.push({ text: t(signer.signed ? "Signed v{version}" : "Not signed v{version}", { version: summary.headVersion }), done: signer.signed });
  }
  return statuses;
}

export function AccessArtifactForm(props: {
  summary: ArtifactSummary;
  members: string[];
  drafts?: ArtifactDraftView[];
  requiredDraftAuthors?: string[];
  readOnly?: boolean;
  busy: boolean;
  onSubmit: (values: ArtifactAccessValues) => Promise<boolean>;
}): JSX.Element {
  useLocale();
  const drafts = props.drafts ?? [];
  const requiredDraftAuthors = props.requiredDraftAuthors ?? [];
  const locked = props.busy || Boolean(props.readOnly);
  const [owner, setOwner] = useState(props.summary.owner);
  const [contributors, setContributors] = useState(props.summary.contributors);
  const [signerMembers, setSignerMembers] = useState(props.summary.approval.requiredSigners);
  const [labels, setLabels] = useState(props.summary.labels.join(", "));
  const savedOwnerMember = props.summary.owner;
  const selectedOwnerMember = normalizeArtifactMember(owner) || savedOwnerMember;
  const isUnsigned = props.summary.paper?.signable === false;
  const canEditSigners = props.summary.lifecycle === "published" && !isUnsigned;
  const accessRows = [
    ...new Set([ARTIFACT_USER_MEMBER, savedOwnerMember, selectedOwnerMember, ...props.members, ...contributors, ...signerMembers].map(normalizeArtifactMember).filter(Boolean))
  ];
  // Draft authors and signers who are no longer in the chat keep their status row,
  // but the server only accepts current members, so their access can't be edited.
  const formerRows = [
    ...new Set([...props.summary.approval.signedCurrent, ...requiredDraftAuthors, ...drafts.map((draft) => draft.author)]
      .map(normalizeArtifactMember).filter((member) => member && !accessRows.includes(member)))
  ];
  const memberRows = [...accessRows, ...formerRows];
  useEffect(() => {
    setOwner(props.summary.owner);
    setContributors(props.summary.contributors);
    setSignerMembers(props.summary.approval.requiredSigners);
    setLabels(props.summary.labels.join(", "));
  }, [props.summary.id, props.summary.owner, props.summary.contributors, props.summary.approval.requiredSigners, props.summary.labels]);

  function savedContributorValues(nextContributors: string[]): string[] {
    return normalizeMemberList(nextContributors).filter((entry) => (
      entry !== ARTIFACT_USER_MEMBER && entry !== savedOwnerMember
    ));
  }

  function accessValues(): ArtifactAccessValues {
    const nextOwner = selectedOwnerMember;
    const nextContributors = normalizeMemberList(contributors).filter((entry) => (
      entry !== ARTIFACT_USER_MEMBER && entry !== nextOwner
    ));
    const values: ArtifactAccessValues = {
      owner: nextOwner,
      contributors: nextContributors,
      labels: splitMemberList(labels)
    };
    if (canEditSigners) {
      values.requiredSigners = normalizeMemberList(signerMembers);
    }
    return values;
  }

  async function toggleContributor(member: string): Promise<void> {
    if (locked || member === ARTIFACT_USER_MEMBER || member === savedOwnerMember || formerRows.includes(member)) {
      return;
    }
    const previous = contributors;
    const nextContributors = contributors.includes(member)
      ? contributors.filter((entry) => entry !== member)
      : [...contributors, member];
    const normalized = savedContributorValues(nextContributors);
    setContributors(normalized);
    if (!await props.onSubmit({ contributors: normalized })) {
      setContributors(previous);
    }
  }

  async function toggleSigner(member: string): Promise<void> {
    if (locked || !canEditSigners) {
      return;
    }
    const previous = signerMembers;
    const normalized = signerMembers.includes(member)
      ? signerMembers.filter((entry) => entry !== member)
      : [...signerMembers, member];
    setSignerMembers(normalized);
    if (!await props.onSubmit({ requiredSigners: normalizeMemberList(normalized) })) {
      setSignerMembers(previous);
    }
  }

  async function saveDetails(): Promise<void> {
    await props.onSubmit(accessValues());
  }

  return (
    <div className="artifact-access-popover" role="dialog" aria-label={t("Manage paper access")}>
      <div className="aap-head">
        <strong>{t("Manage access")}</strong>
        <span>{t(props.readOnly ? "Archived — restore it to change access" : isUnsigned ? "Who can edit this paper" : "Who can edit and sign this paper")}</span>
      </div>
      <div className="aap-list">
        {memberRows.map((member) => {
          const isOwner = member === savedOwnerMember;
          const isFormer = formerRows.includes(member);
          const isUser = member === ARTIFACT_USER_MEMBER;
          const canWrite = isUser || isOwner || contributors.includes(member);
          const tags = [
            isUser ? t("User") : undefined,
            isOwner ? t("Owner") : undefined,
            contributors.includes(member) && !isOwner ? t("Editor") : undefined,
            signerMembers.includes(member) ? t("Signer") : undefined
          ].filter(Boolean);
          const statuses = artifactMemberStatuses(member, props.summary, drafts, requiredDraftAuthors);
          return (
            <div className="aap-row" key={member}>
              <span className="aap-name">
                {artifactMemberText(member)}
                <span className="aap-tag">{isFormer ? t("Not in this chat") : tags.join(" · ") || t("Viewer")}</span>
                {statuses.length > 0 && (
                  <span className="aap-status" data-testid={`artifact-access-status-${member}`}>
                    {statuses.map((status, index) => (
                      <span key={status.text}>
                        {index > 0 ? " · " : ""}
                        <span className={status.done ? "is-done" : "is-pending"}>{status.text}</span>
                      </span>
                    ))}
                  </span>
                )}
              </span>
              <div className="aap-perms">
                <button
                  type="button"
                  className={`aap-perm${canWrite ? " on" : ""}`}
                  aria-pressed={canWrite}
                  disabled={locked || isUser || isOwner || isFormer}
                  data-testid={`artifact-access-write-${member}`}
                  title={isUser ? t("User always keeps write permission") : isOwner ? t("Owner can always write") : undefined}
                  onClick={() => void toggleContributor(member)}
                >
                  <PencilSimpleIcon size={13} aria-hidden /> {t("Write")}
                </button>
                {canEditSigners && !isFormer && (
                  <button
                    type="button"
                    className={`aap-perm${signerMembers.includes(member) ? " on" : ""}`}
                    aria-pressed={signerMembers.includes(member)}
                    disabled={locked}
                    data-testid={`artifact-access-sign-${member}`}
                    onClick={() => void toggleSigner(member)}
                  >
                    <SealCheckIcon size={13} aria-hidden /> {t("Sign")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="aap-fields">
        <label>
          <span>{t("Owner")}</span>
          <AppSelect
            className="w-full"
            value={selectedOwnerMember}
            disabled={locked}
            testId="artifact-access-owner"
            placeholder={t("Owner")}
            ariaLabel={t("Owner")}
            options={accessRows.map((member) => ({ value: member, label: artifactMemberText(member) }))}
            onValueChange={setOwner}
          />
        </label>
        <label>
          <span>{t("Labels")}</span>
          <input
            value={labels}
            disabled={locked}
            placeholder="plan, v1"
            data-testid="artifact-access-labels"
            onChange={(event) => setLabels(event.currentTarget.value)}
          />
        </label>
        {!props.readOnly && (
          <button
            type="button"
            className="artifact-secondary-action"
            disabled={props.busy}
            data-testid="artifact-access-save-details"
            onClick={() => void saveDetails()}
          >
            {t("Save details")}
          </button>
        )}
      </div>
    </div>
  );
}

function normalizeMemberList(values: string[]): string[] {
  return [...new Set(values.map(normalizeArtifactMember).filter(Boolean))];
}
