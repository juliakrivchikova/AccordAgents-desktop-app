import { useEffect, useRef, useState } from "react";
import { TrashIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t, useLocale } from "@/renderer/lib/i18n";
import { memoryProjectName, type MemoryNote, type MemoryNoteSummary, type MemorySetScopeRequest } from "../../../shared/memory";
import { MarkdownText } from "../content/markdown-text";
import { AppSelect, IconButton, type AppSelectOption } from "../primitives";
import { errorText } from "../../app/conversation-helpers";
import { DeleteConfirmationDialog } from "./delete-confirmation-dialog";
import { MemoryFullContentRow } from "./memory-full-content-row";
import { memoryDate, memoryKindLabel, memoryScopeLabel } from "./memory-settings-item";
import { Delayed } from "@/components/ui/delayed";

const PROJECT_OPTION_PREFIX = "project:";

function buildScopeOptions(note: MemoryNoteSummary, projects: readonly string[]): AppSelectOption[] {
  const allProjects = note.scope === "project" && note.projectPath && !projects.includes(note.projectPath)
    ? [...projects, note.projectPath]
    : [...projects];
  const nameCounts = new Map<string, number>();
  for (const projectPath of allProjects) {
    const name = memoryProjectName(projectPath).toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const options: AppSelectOption[] = [];
  if (note.scope === "unmatched" || note.tags.includes("cli-memory")) {
    options.push({ value: "unmatched", label: t("Unmatched (hidden from members)") });
  }
  options.push({ value: "global", label: t("Global (every member)") });
  for (const projectPath of allProjects) {
    const name = memoryProjectName(projectPath);
    const duplicate = (nameCounts.get(name.toLowerCase()) ?? 0) > 1;
    options.push({
      value: `${PROJECT_OPTION_PREFIX}${projectPath}`,
      label: duplicate ? t("Project: {name} ({path})", { name, path: projectPath }) : t("Project: {name}", { name })
    });
  }
  return options;
}

/** A note opened from Settings → Memory: read it whole, change its visibility
 *  scope when applicable, or delete it. */
export function MemoryNoteDialog(props: {
  note: MemoryNoteSummary | undefined;
  roleLabels: Record<string, string>;
  chatTitles: Record<string, string>;
  projects: readonly string[];
  onClose: () => void;
  onUpdated: (note: MemoryNote) => void;
  onDeleted: () => void;
  onChanged: () => void;
}): JSX.Element {
  useLocale();
  const { note } = props;
  const [full, setFull] = useState<MemoryNote | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [savingScope, setSavingScope] = useState(false);
  const activeNoteIdRef = useRef<string | undefined>(note?.id);
  activeNoteIdRef.current = note?.id;

  useEffect(() => {
    setFull(undefined);
    setError(undefined);
    setSavingScope(false);
    if (!note) return;
    let cancelled = false;
    void window.consensus.readMemoryNote({ noteId: note.id })
      .then((result) => {
        if (cancelled) return;
        if (result.ok) setFull(result.value);
        else setError(result.error.message);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(errorText(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [note?.id, note?.version]);

  async function remove(): Promise<void> {
    if (!note) return;
    setDeleting(true);
    setError(undefined);
    try {
      const result = await window.consensus.deleteMemoryNote({ noteId: note.id });
      if (!result.ok) {
        setError(result.error.message);
        throw new Error(result.error.message);
      }
      props.onDeleted();
    } catch (caught) {
      setError((current) => current ?? errorText(caught));
      throw caught;
    } finally {
      setDeleting(false);
    }
  }

  async function changeScope(value: string): Promise<void> {
    if (!note) return;
    const targetId = note.id;
    const request: MemorySetScopeRequest = value.startsWith(PROJECT_OPTION_PREFIX)
      ? { noteId: targetId, scope: "project", projectPath: value.slice(PROJECT_OPTION_PREFIX.length) }
      : { noteId: targetId, scope: value === "unmatched" ? "unmatched" : "global" };
    setSavingScope(true);
    setError(undefined);
    try {
      const result = await window.consensus.setMemoryNoteScope(request);
      if (!result.ok) {
        if (activeNoteIdRef.current === targetId) setError(result.error.message);
        return;
      }
      if (activeNoteIdRef.current === targetId) setFull(result.value);
      props.onUpdated(result.value);
    } catch (caught: unknown) {
      if (activeNoteIdRef.current === targetId) setError(errorText(caught));
    } finally {
      if (activeNoteIdRef.current === targetId) setSavingScope(false);
    }
  }

  // What was read just now wins over the list's summary of it.
  const shown: MemoryNoteSummary | undefined = full ?? note;
  const canMoveScope = Boolean(shown && !shown.archivedAt && (shown.scope === "unmatched" || shown.scope === "global" || shown.scope === "project"));
  const scopeValue = shown?.scope === "project" && shown.projectPath
    ? `${PROJECT_OPTION_PREFIX}${shown.projectPath}`
    : shown?.scope === "unmatched" ? "unmatched" : "global";
  const scopeOptions = shown && canMoveScope ? buildScopeOptions(shown, props.projects) : [];
  const meta = shown ? [
    memoryScopeLabel(shown, props.roleLabels, props.chatTitles),
    shown.updatedBy !== shown.author && shown.updatedBy !== "server"
      ? t("@{author}, changed by @{updatedBy}", { author: shown.author, updatedBy: shown.updatedBy })
      : `@${shown.author}`,
    t("updated {date}", { date: memoryDate(shown.updatedAt) }),
    ...(shown.lastReadAt ? [t("last read {date}", { date: memoryDate(shown.lastReadAt) })] : []),
    ...(shown.verifiedAt ? [t("checked {date}", { date: memoryDate(shown.verifiedAt) })] : []),
    ...(shown.awaitingRepository ? [t("waits for the repository")] : []),
    ...(shown.archivedAt ? [t("archived {date}", { date: memoryDate(shown.archivedAt) })] : [])
  ] : [];
  return (
    <>
      <Dialog open={Boolean(note)} onOpenChange={(nextOpen) => { if (!nextOpen) props.onClose(); }}>
        <DialogContent className="roles-editor-dialog" data-testid="memory-note-dialog" showCloseButton={false}>
          <DialogHeader className="roles-editor-head">
            <div className="roles-editor-title-row">
              <span className="roles-editor-title-text">
                <DialogTitle>{shown?.title ?? ""}</DialogTitle>
              </span>
              {shown && <span className="roles-kind-badge is-built-in">{memoryKindLabel(shown.kind)}</span>}
              <DialogClose asChild>
                <IconButton className="roles-editor-close" label={t("Close note")} icon={XIcon} data-testid="memory-note-close" />
              </DialogClose>
            </div>
          </DialogHeader>
          <div className="roles-editor-body">
            <div className="memory-note-meta">{meta.join(", ")}</div>
            {shown && shown.tags.length > 0 && <div className="memory-note-meta">{shown.tags.map((tag) => `#${tag}`).join(" ")}</div>}
            {shown?.description && <div className="memory-note-meta" data-testid="memory-note-description">{t("Description: {description}", { description: shown.description })}</div>}
            {canMoveScope && (
              <div className="memory-note-scope-row">
                <AppSelect
                  value={scopeValue}
                  options={scopeOptions}
                  placeholder={t("Visibility")}
                  prefix={t("Visibility:")}
                  size="sm"
                  disabled={savingScope || deleting}
                  ariaLabel={t("Note visibility scope")}
                  testId="memory-note-scope-select"
                  onValueChange={(nextValue) => { void changeScope(nextValue); }}
                />
              </div>
            )}
            <div className="roles-preview-box markdown-preview is-readonly memory-note-body" data-testid="memory-note-body">
              {full ? <MarkdownText content={full.body} /> : <span className="memory-note-meta">{error ? "" : <Delayed>{t("Loading")}</Delayed>}</span>}
            </div>
            {full?.source && <div className="memory-note-meta memory-note-source">{t("Source: {source}", { source: full.source })}</div>}
            <MemoryFullContentRow key={note?.id} note={full} onChanged={(changed) => {
              // A late answer for a note no longer open changes only the list.
              setFull((current) => current?.id === changed.id ? changed : current);
              props.onChanged();
            }} />
            {error && <div className="inline-error roles-editor-error">{error}</div>}
          </div>
          <DialogFooter className="roles-editor-footer">
            <Button type="button" variant="destructive" size="sm" className="roles-editor-delete" disabled={!note || deleting}
              data-testid="memory-note-delete" onClick={() => setConfirmOpen(true)}>
              <TrashIcon size={14} aria-hidden />
              {t("Delete note")}
            </Button>
            <DialogClose asChild>
              <Button type="button" variant="outline" size="sm" className="roles-editor-cancel" data-testid="memory-note-dialog-close">
                {t("Close")}
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DeleteConfirmationDialog
        open={confirmOpen}
        title={t("Delete this note?")}
        description={t("Members will no longer find it. This cannot be undone.")}
        confirmLabel={t("Delete note")}
        pending={deleting}
        onOpenChange={setConfirmOpen}
        onConfirm={remove}
      />
    </>
  );
}
