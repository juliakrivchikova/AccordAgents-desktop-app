import { UserIcon } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";

import type { MemoryNoteSummary } from "../../../shared/memory";

/** A note's kind as Settings shows it: runbooks and articles only (no task
 *  status reaches Settings, 2026-12-03). */
export function memoryKindLabel(kind: MemoryNoteSummary["kind"]): string {
  return t(kind === "runbook" ? "Runbook" : "Article");
}

export function memoryDate(value: string | undefined): string {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function folderName(projectPath: string | undefined): string {
  if (!projectPath) return t("a project");
  const parts = projectPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? projectPath;
}

function unmatchedFolderLabel(folder: string | undefined): string {
  if (!folder) return t("hidden from members");
  if (/[\\/]/.test(folder)) return folderName(folder);
  const trimmed = folder.replace(/^-(?:Users|home)-[^-]+-/i, "").replace(/^-+/, "");
  return trimmed || folder;
}

/** Who sees the note, in the User's words. */
export function memoryScopeLabel(note: MemoryNoteSummary, roleLabels: Record<string, string>, chatTitles: Record<string, string>): string {
  if (note.scope === "global") return t("Every member");
  if (note.scope === "project") return t("Project {name}", { name: folderName(note.projectPath) });
  if (note.scope === "role") {
    const roleName = note.roleId ? roleLabels[note.roleId] ?? note.roleId : "";
    return roleName ? t("Role {name}", { name: roleName }) : t("Role");
  }
  if (note.scope === "unmatched") return t("Unmatched ({folder})", { folder: unmatchedFolderLabel(note.unmatchedFolder) });
  const deleted = t("deleted chat");
  return t("Chat “{title}”", { title: note.conversationId ? chatTitles[note.conversationId] ?? deleted : deleted });
}

/** One note in Settings → Memory, as a card like a role's. */
export function MemoryNoteCard(props: {
  note: MemoryNoteSummary;
  roleLabels: Record<string, string>;
  chatTitles: Record<string, string>;
  onOpen: () => void;
}): JSX.Element {
  useLocale();
  const { note } = props;
  const state = note.archivedAt
    ? t("archived {date}", { date: memoryDate(note.archivedAt) })
    : note.awaitingRepository
      ? t("waits for the repository")
      : note.loadFullContent
        ? t("loaded in full")
        : "";
  return (
    <button type="button" className="roles-card memory-card" data-testid="memory-note" data-note-id={note.id} onClick={props.onOpen}>
      <span className="roles-card-head">
        <span className="roles-card-title-row">
          <strong title={note.title}>{note.title}</strong>
          <span className="roles-kind-badge is-built-in">{memoryKindLabel(note.kind)}</span>
        </span>
      </span>
      <span className="roles-card-summary">
        {memoryScopeLabel(note, props.roleLabels, props.chatTitles)}
        {note.tags.length > 0 && <span className="memory-card-tags">{`, ${note.tags.map((tag) => `#${tag}`).join(" ")}`}</span>}
      </span>
      <span className="roles-no-participants">
        <UserIcon size={15} aria-hidden />
        <span className="memory-card-footer-text">
          @{note.author}, {memoryDate(note.updatedAt)}{state ? `, ${state}` : ""}
        </span>
      </span>
    </button>
  );
}
