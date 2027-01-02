import { useContext, useEffect, useMemo, useState } from "react";
import { FileTextIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { decisionsNeeded } from "../../../shared/artifacts";
import type { TaskPaper } from "../../../shared/taskPapers";
import type { TaskRecord } from "../../../shared/tasks";
import type { ArtifactSummary } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { PaperSignaturePill, signatureOf, type PaperSignature } from "../artifacts/paper-status";
import { IconButton } from "../primitives";
import { useOpenPaper } from "../artifacts/open-paper";
import type { TaskChange } from "./use-tasks";

/** The papers of a task as their chats have them, by id. */
export type PapersNow = ReadonlyMap<string, ArtifactSummary>;

const NO_PAPERS: TaskPaper[] = [];

/** Where a task's papers stand now: a task knows only their versions. Read in the chats they were written in, as those change. */
export function usePapersNow(papers: readonly TaskPaper[] = NO_PAPERS): PapersNow {
  const known = useContext(ArtifactsContext)?.byId;
  const [read, setRead] = useState<PapersNow>(new Map());
  const chats = [...new Set(papers.filter(({ artifactId }) => !known?.has(artifactId)).map(({ conversationId }) => conversationId))].join(" ");
  useEffect(() => {
    if (!chats) return undefined;
    let isGone = false;
    const readChat = async (conversationId: string): Promise<void> => {
      const result = await window.consensus.listArtifacts({ conversationId }).catch(() => undefined);
      if (!isGone && result?.ok) setRead((current) => new Map([...current, ...result.value.map((paper) => [paper.id, paper] as const)]));
    };
    chats.split(" ").forEach((chat) => void readChat(chat));
    const off = window.consensus.onArtifactsUpdated?.(({ conversationId }) => { if (chats.split(" ").includes(conversationId)) void readChat(conversationId); });
    return () => { isGone = true; off?.(); };
  }, [chats]);
  return useMemo(() => new Map(papers.flatMap(({ artifactId }) => {
    const paper = known?.get(artifactId) ?? read.get(artifactId);
    return paper ? [[artifactId, paper] as const] : [];
  })), [papers, known, read]);
}

/** What a task shows of a paper: what its chat says, else what the task itself knows. Nothing is said of a signature nobody knows about. */
function shownPaper(paper: TaskPaper, now: ArtifactSummary | undefined): { paper: TaskPaper; name: string; asks: number; signature?: PaperSignature } {
  return {
    paper, name: now?.name ?? paper.name, asks: (now ? !now.archivedAt && now.openDecisions : paper.openDecisions) || 0,
    signature: signatureOf(now?.paper) ?? (paper.status === "signed" ? "signed" : undefined)
  };
}

/** What is still to be signed comes first. */
const SIGNATURE_ORDER: Record<PaperSignature, number> = { "not-signed": 0, signed: 1, "not-needed": 2 };

interface AttachPaperProps {
  task: Pick<TaskRecord, "papers" | "conversationId">;
  /** Attaches papers to the task, or takes them off it. */
  onPapers: (change: Pick<TaskChange, "addPapers" | "removePapers">) => void;
}

interface TaskPapersProps extends AttachPaperProps {
  /** As their chats have them (usePapersNow). */
  now: PapersNow;
}

/** The papers of a task in one list (the User, 2027-01-02): which are signed, and what waits for a decision of hers. A row opens its paper. */
export const TaskPapers = ({ task, now, onPapers }: TaskPapersProps): JSX.Element => {
  useLocale();
  const open = useOpenPaper();
  const { papers = NO_PAPERS } = task;
  const place = ({ signature }: { signature?: PaperSignature }): number => SIGNATURE_ORDER[signature ?? "not-signed"];
  return (
    <div className="task-papers">
      {papers.length > 0 && (
        <ul>
          {papers.map((paper) => shownPaper(paper, now.get(paper.artifactId))).sort((left, right) => place(left) - place(right)).map(({ paper, name, asks, signature }) => (
            <li key={paper.artifactId} data-testid="task-paper">
              <button type="button" className="task-paper-open" onClick={() => open(paper)}>
                <FileTextIcon size={14} aria-hidden="true" />
                <span className="task-paper-name">{name}</span>
                {(asks > 0 || signature) && (
                  <span className="task-paper-state">
                    {asks > 0 && <strong>{t(decisionsNeeded(asks))}</strong>}
                    {signature && <PaperSignaturePill signature={signature} />}
                  </span>
                )}
              </button>
              <IconButton icon={XIcon} size="xs" label={t("Take the paper off")} tooltip={t("Take the paper off")} className="task-paper-remove w-5" onClick={() => onPapers({ removePapers: [paper.artifactId] })} />
            </li>
          ))}
        </ul>
      )}
      <AttachPaper task={task} onPapers={onPapers} />
    </div>
  );
};

/** A menu of the papers of the task's chat that are not attached yet, those that wait for the User marked; nothing of a task with no chat. */
export const AttachPaper = ({ task: { papers: attached = NO_PAPERS, conversationId }, onPapers }: AttachPaperProps): JSX.Element | null => {
  useLocale();
  /** Read each time the menu is asked for; it opens with them. */
  const [papers, setPapers] = useState<ArtifactSummary[]>();
  if (!conversationId) return null;
  const openMenu = async (): Promise<void> => {
    const result = await window.consensus.listArtifacts({ conversationId });
    if (result.ok) setPapers(result.value.filter(({ id, lifecycle, archivedAt }) => lifecycle === "published" && !archivedAt && !attached.some(({ artifactId }) => artifactId === id)));
    else toast.error(tMessage(result.error.message));
  };
  return (
    <DropdownMenu open={papers !== undefined} onOpenChange={(open) => { if (open) void openMenu(); else setPapers(undefined); }}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="task-add" data-testid="task-attach-paper"><PlusIcon size={12} aria-hidden="true" />{t("Attach paper")}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-w-[min(420px,90vw)] min-w-56">
        {papers?.map(({ id, name, openDecisions }) => (
          <DropdownMenuItem key={id} onSelect={() => onPapers({ addPapers: [id] })}>
            <FileTextIcon className="text-ui-text-3" aria-hidden="true" />
            <span className="truncate">{name}</span>
            {openDecisions !== undefined && <span className="ml-auto shrink-0 pl-4 text-ui-12 text-ui-warning">{t(decisionsNeeded(openDecisions))}</span>}
          </DropdownMenuItem>
        ))}
        {papers?.length === 0 && <DropdownMenuLabel>{t(attached.length > 0 ? "This chat has no other papers." : "This chat has no papers yet.")}</DropdownMenuLabel>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
