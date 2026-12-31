import { useContext, useState } from "react";
import { ArrowUpRightIcon, FileTextIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { decisionsNeeded } from "../../../shared/artifacts";
import type { TaskPaper } from "../../../shared/taskPapers";
import type { ArtifactSummary } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { IconButton } from "../primitives";

/** Opens a paper beside the chat that is shown, or, from the board or of another chat, in its own chat. */
function useOpenPaper(): (paper: Pick<TaskPaper, "artifactId" | "conversationId">) => void {
  const artifacts = useContext(ArtifactsContext);
  return ({ artifactId, conversationId }) => {
    if (artifacts?.byId.has(artifactId)) artifacts.openArtifact(artifactId);
    else void window.consensus.openTaskChat({ conversationId, artifactId });
  };
}

/** A paper attached to a task, in a row as its links have. */
export const TaskPaperRow = ({ paper, onRemove }: { paper: TaskPaper; onRemove: () => void }): JSX.Element => {
  useLocale();
  const open = useOpenPaper();
  return (
    <li className="task-link" data-testid="task-paper">
      <button type="button" className="message-link" onClick={() => open(paper)}>{paper.name}</button>
      <ArrowUpRightIcon size={11} className="task-link-arrow" aria-hidden="true" />
      <span className="task-link-url">{t("Paper, version {version}", { version: paper.version })}</span>
      <IconButton icon={XIcon} size="xs" label={t("Take the paper off")} tooltip={t("Take the paper off")} className="task-link-remove" onClick={onRemove} />
    </li>
  );
};

interface AttachPaperProps {
  chatId: string;
  attached: readonly TaskPaper[];
  onAttach: (artifactId: string) => void;
}

/** A menu of the papers of the task's chat that are not attached yet, those that wait for the User marked. */
export const AttachPaper = ({ chatId, attached, onAttach }: AttachPaperProps): JSX.Element => {
  useLocale();
  /** Read each time the menu is asked for; it opens with them. */
  const [papers, setPapers] = useState<ArtifactSummary[]>();
  const openMenu = async (): Promise<void> => {
    const result = await window.consensus.listArtifacts({ conversationId: chatId });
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
          <DropdownMenuItem key={id} onSelect={() => onAttach(id)}>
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
