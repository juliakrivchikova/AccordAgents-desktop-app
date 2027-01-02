import { useRef, useState, type ReactNode, type Ref } from "react";
import { ArchiveIcon, SealCheckIcon, CheckIcon, CaretDownIcon, GitDiffIcon, FileTextIcon, PencilSimpleIcon, ArrowCounterClockwiseIcon, UploadSimpleIcon, UsersIcon } from "@phosphor-icons/react";
import { DropdownMenu } from "radix-ui";

import { t, useLocale } from "@/renderer/lib/i18n";
import { ArtifactApprovedMark } from "./artifact-approval-badge";
import type { PaperActs } from "./use-paper-acts";

export type ArtifactMenuAction = "publish" | "sign" | "rename" | "access" | "archive" | "restore";

export interface ArtifactActionsMenuProps {
  title: string;
  // A short muted tag after the title when the screen shows something other
  // than the current version: an older version, a draft, draft collection.
  tag?: string;
  approved: boolean;
  meta: string[];
  // The Version entry (ArtifactVersionSubmenu), placed under the meta lines.
  versionMenu?: ReactNode;
  view?: { showDiff: boolean; fromVersion: number; onChange: (showDiff: boolean) => void };
  signVersion?: number;
  /** It is a Draft; it cannot be published while there are problems. */
  publish?: PaperActs["publish"];
  archived: boolean;
  canRename: boolean;
  canManage: boolean;
  busy: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
  onSign: () => void;
  onRename: () => void;
  onOpenAccess: () => void;
  onArchivedChange: (archived: boolean) => void;
  /** What is done with the tab it is the name of, under the rest. A tab is dragged by its name: the menu opens once the press ends. */
  tabItems?: ReactNode;
}

// Which actions the title menu offers. Edit and copy stay on the content itself; Publish
// and Sign are deliberately in both places — here for discoverability, and as a shortcut on
// the content surface — so the two share one gate in the panel (see signVersion, usePaperActs).
export function artifactMenuActions(props: Pick<ArtifactActionsMenuProps, "publish" | "signVersion" | "canRename" | "canManage" | "archived">): ArtifactMenuAction[] {
  const actions: ArtifactMenuAction[] = [];
  if (props.publish) {
    actions.push("publish");
  }
  if (props.signVersion !== undefined) {
    actions.push("sign");
  }
  if (props.canRename) {
    actions.push("rename");
  }
  if (props.canManage) {
    actions.push("access", props.archived ? "restore" : "archive");
  }
  return actions;
}

export function ArtifactActionsMenu(props: ArtifactActionsMenuProps): JSX.Element {
  useLocale();
  const actions = artifactMenuActions(props);
  const main = actions.filter((action) => action !== "archive" && action !== "restore");
  const lifecycle = actions.filter((action) => action === "archive" || action === "restore");
  const [open, setOpen] = useState(false);
  const isInTab = props.tabItems !== undefined;
  // The field of the new name has the focus then, not the button of the menu.
  const isRenamed = useRef(false);
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild onPointerDown={isInTab ? (event) => event.preventDefault() : undefined} onClick={isInTab ? () => setOpen(true) : undefined}>
        <button
          ref={props.triggerRef}
          type="button"
          className="artifact-title-trigger"
          data-testid="artifact-actions-menu"
          title={props.title}
        >
          <span>{props.title}</span>
          {props.tag ? <span className="artifact-title-tag" data-testid="artifact-title-tag">{props.tag}</span> : null}
          {props.approved && <ArtifactApprovedMark />}
          <CaretDownIcon size={15} aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="artifact-menu ui-motion-popup" align="start" sideOffset={6} collisionPadding={12} onCloseAutoFocus={(event) => { if (isRenamed.current) event.preventDefault(); isRenamed.current = false; }}>
          {props.meta.length > 0 && <div className="artifact-menu-meta">{props.meta.map((line) => <div key={line}>{line}</div>)}</div>}
          {props.versionMenu && (
            <>
              {props.meta.length > 0 && <DropdownMenu.Separator className="artifact-menu-separator" />}
              {props.versionMenu}
            </>
          )}
          {props.view && (
            <>
              <DropdownMenu.Separator className="artifact-menu-separator" />
              <DropdownMenu.Label className="artifact-menu-label">{t("View")}</DropdownMenu.Label>
              <DropdownMenu.RadioGroup
                value={props.view.showDiff ? "changes" : "content"}
                onValueChange={(value) => props.view?.onChange(value === "changes")}
              >
                <DropdownMenu.RadioItem value="content" className="artifact-menu-item" disabled={props.busy}>
                  <FileTextIcon aria-hidden />
                  <span className="artifact-menu-item-label">{t("Content")}</span>
                  <DropdownMenu.ItemIndicator className="artifact-menu-indicator"><CheckIcon aria-hidden /></DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="changes" className="artifact-menu-item" disabled={props.busy} data-testid="artifact-show-diff-toggle">
                  <GitDiffIcon aria-hidden />
                  <span className="artifact-menu-item-label">{t("Changes since v{version}", { version: props.view.fromVersion })}</span>
                  <DropdownMenu.ItemIndicator className="artifact-menu-indicator"><CheckIcon aria-hidden /></DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              </DropdownMenu.RadioGroup>
            </>
          )}
          {main.length > 0 && <DropdownMenu.Separator className="artifact-menu-separator" />}
          {main.map((action) => (
            action === "publish" ? (
              <DropdownMenu.Item key={action} className="artifact-menu-item" disabled={props.busy || props.publish!.problems.length > 0} onSelect={props.publish!.act}>
                <UploadSimpleIcon aria-hidden /><span className="artifact-menu-item-label">{t("Publish")}</span>
              </DropdownMenu.Item>
            ) : action === "sign" ? (
              <DropdownMenu.Item key={action} className="artifact-menu-item" disabled={props.busy} onSelect={props.onSign}>
                <SealCheckIcon aria-hidden /><span className="artifact-menu-item-label">{t("Sign v{version}", { version: props.signVersion ?? "" })}</span>
              </DropdownMenu.Item>
            ) : action === "rename" ? (
              <DropdownMenu.Item key={action} className="artifact-menu-item" disabled={props.busy} onSelect={() => { isRenamed.current = true; props.onRename(); }}>
                <PencilSimpleIcon aria-hidden /><span className="artifact-menu-item-label">{t("Rename")}</span>
              </DropdownMenu.Item>
            ) : (
              <DropdownMenu.Item key={action} className="artifact-menu-item" disabled={props.busy} onSelect={props.onOpenAccess}>
                <UsersIcon aria-hidden /><span className="artifact-menu-item-label">{t("Members & access")}</span>
              </DropdownMenu.Item>
            )
          ))}
          {lifecycle.length > 0 && <DropdownMenu.Separator className="artifact-menu-separator" />}
          {lifecycle.map((action) => (
            <DropdownMenu.Item
              key={action}
              className="artifact-menu-item"
              disabled={props.busy}
              onSelect={() => props.onArchivedChange(action === "archive")}
            >
              {action === "archive" ? <ArchiveIcon aria-hidden /> : <ArrowCounterClockwiseIcon aria-hidden />}
              <span className="artifact-menu-item-label">{t(action === "archive" ? "Archive" : "Restore")}</span>
            </DropdownMenu.Item>
          ))}
          {props.tabItems && <><DropdownMenu.Separator className="artifact-menu-separator" />{props.tabItems}</>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
