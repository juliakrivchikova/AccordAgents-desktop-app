import { Fragment, useEffect, useState } from "react";
import { KeyIcon, PencilSimpleIcon, PlusIcon, TrashIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { AgentHealth, CliProviderHost, CliProviderHostCli, CliProviderHostUpdate, CliProviderHostVendor, ProviderSettings } from "../../../shared/types";
import {
  CLI_PROVIDER_HOST_CLIS,
  cliProviderHostDefaultBaseUrl,
  cliProviderHostDefaultLabel,
  cliProviderHostValidationError,
  cliProviderHostVendorLabel,
  cliProviderHostVendorsFor
} from "../../../shared/cliProviderHosts";
import { readinessForParticipant } from "../../../shared/cliReadiness";
import { AppSelect, FormRow, IconButton } from "../primitives";
import { DeleteConfirmationDialog } from "./delete-confirmation-dialog";

const CLI_LABELS: Record<CliProviderHostCli, string> = { "claude-code": "Claude Code", "codex-cli": "Codex CLI", "gemini-cli": "Antigravity CLI" };

/** Added providers listed under the built-in CLIs in Local CLI setup, plus the
 *  Add / edit dialog. A provider is "ready" when its CLI runs and it has a key. */
export function ProviderHostRows(props: {
  hosts: CliProviderHost[];
  agents: AgentHealth[];
  providers: ProviderSettings[];
  onAdd: () => void;
  onEdit: (host: CliProviderHost) => void;
}): JSX.Element {
  useLocale();
  return (
    <>
      {props.hosts.map((host) => (
        <Fragment key={host.id}>
          <div className="gen-card-divider" />
          <div className="gen-cli-row gen-host-row" data-provider-host-id={host.id}>
            <span className="gen-cli-icon gen-host-icon" aria-hidden>
              <KeyIcon size={18} />
            </span>
            <div className="gen-cli-text">
              <div className="gen-cli-name">{host.label}</div>
              <div className="gen-cli-sub">{hostStatusLine(host, props.agents, props.providers)}</div>
            </div>
            <IconButton
              label={t("Edit {name}", { name: host.label })}
              icon={PencilSimpleIcon}
              data-testid={`provider-host-edit-${host.id}`}
              onClick={() => props.onEdit(host)}
            />
          </div>
        </Fragment>
      ))}
      <div className="gen-card-divider" />
      <div className="gen-host-add-row">
        <Button type="button" variant="outline" size="sm" data-testid="provider-host-add" onClick={props.onAdd}
          className="text-ui-13 font-normal">
          <PlusIcon size={14} aria-hidden />
          {t("Add provider")}
        </Button>
        <span className="gen-host-add-hint">{t("Reach another vendor's models through Claude Code, Codex or Antigravity with your own API key.")}</span>
      </div>
    </>
  );
}

function hostStatusLine(host: CliProviderHost, agents: AgentHealth[], providers: ProviderSettings[]): string {
  const cli = CLI_LABELS[host.cli];
  const via = t("via {cli}", { cli });
  switch (readinessForParticipant({ kind: host.cli, host }, agents, providers)) {
    case "disabled":
      return t("{cli} is turned off", { cli });
    case "checking":
      return t("Checking {cli}", { cli });
    case "could-not-verify":
      return t("Could not verify {cli}", { cli });
    case "not-detected":
      return t("{cli} not detected · {via}", { cli, via });
    case "failed-to-run":
      return t("{cli} failed to run · {via}", { cli, via });
    case "sign-in-required":
      return t("API key missing · {via}", { via });
    case "ready":
      return `${t("Ready")} · ${cliProviderHostVendorLabel(host.vendor)} · ${via}`;
  }
}

export interface ProviderHostEditorState {
  type: "create" | "edit";
  host?: CliProviderHost;
}

interface HostDraft {
  cli: CliProviderHostCli;
  vendor: CliProviderHostVendor;
  label: string;
  baseUrl: string;
  /** undefined = keep the stored key (edit); string = replace / set. */
  apiKey: string | undefined;
}

function initialHostDraft(state: ProviderHostEditorState | undefined): HostDraft {
  if (state?.host) {
    return { cli: state.host.cli, vendor: state.host.vendor, label: state.host.label, baseUrl: state.host.baseUrl, apiKey: undefined };
  }
  const cli: CliProviderHostCli = "claude-code";
  const vendor: CliProviderHostVendor = "zai";
  return {
    cli,
    vendor,
    label: cliProviderHostDefaultLabel(vendor, cli),
    baseUrl: cliProviderHostDefaultBaseUrl(vendor, cli),
    apiKey: ""
  };
}

export function ProviderHostEditorDialog(props: {
  editor?: ProviderHostEditorState;
  hosts: CliProviderHost[];
  onSave: (update: CliProviderHostUpdate) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}): JSX.Element {
  useLocale();
  const open = Boolean(props.editor);
  const host = props.editor?.host;
  const [draft, setDraft] = useState<HostDraft>(() => initialHostDraft(props.editor));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // Validation is shown once the user has tried to save, not on a fresh form.
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(initialHostDraft(props.editor));
      setSaving(false);
      setDeleting(false);
      setDeleteConfirmOpen(false);
      setError(undefined);
      setAttempted(false);
    }
  }, [open, props.editor]);

  const vendors = cliProviderHostVendorsFor(draft.cli);
  const isDefaultName = (label: string, vendor: CliProviderHostVendor, cli: CliProviderHostCli): boolean =>
    label.trim() === "" || label.trim() === cliProviderHostDefaultLabel(vendor, cli);
  const isDefaultUrl = (url: string, vendor: CliProviderHostVendor, cli: CliProviderHostCli): boolean =>
    url.trim() === "" || url.trim() === cliProviderHostDefaultBaseUrl(vendor, cli);

  // Switching vendor or CLI re-seeds name and URL unless the user typed their own.
  function selectCli(cli: CliProviderHostCli): void {
    setDraft((current) => {
      const vendor = cliProviderHostVendorsFor(cli).includes(current.vendor) ? current.vendor : cliProviderHostVendorsFor(cli)[0];
      return {
        ...current,
        cli,
        vendor,
        label: isDefaultName(current.label, current.vendor, current.cli) ? cliProviderHostDefaultLabel(vendor, cli) : current.label,
        baseUrl: isDefaultUrl(current.baseUrl, current.vendor, current.cli) ? cliProviderHostDefaultBaseUrl(vendor, cli) : current.baseUrl
      };
    });
  }

  function selectVendor(vendor: CliProviderHostVendor): void {
    setDraft((current) => ({
      ...current,
      vendor,
      label: isDefaultName(current.label, current.vendor, current.cli) ? cliProviderHostDefaultLabel(vendor, current.cli) : current.label,
      baseUrl: isDefaultUrl(current.baseUrl, current.vendor, current.cli) ? cliProviderHostDefaultBaseUrl(vendor, current.cli) : current.baseUrl
    }));
  }

  const rawValidation = cliProviderHostValidationError(draft);
  const validation = (rawValidation ? t(rawValidation) : undefined)
    ?? (!host && !draft.apiKey?.trim() ? t("Paste the provider's API key.") : undefined)
    ?? (props.hosts.some((item) => item.id !== host?.id && item.label.trim().toLowerCase() === draft.label.trim().toLowerCase())
      ? t("A provider named \"{name}\" already exists.", { name: draft.label.trim() })
      : undefined);
  const canSave = !saving;

  async function save(): Promise<void> {
    setAttempted(true);
    if (validation || saving) {
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await props.onSave({
        id: host?.id,
        cli: draft.cli,
        vendor: draft.vendor,
        label: draft.label.trim(),
        baseUrl: draft.baseUrl.trim(),
        ...(draft.apiKey !== undefined ? { apiKey: draft.apiKey } : {})
      });
      props.onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  async function deleteHost(): Promise<void> {
    if (!host || deleting) {
      return;
    }
    setDeleting(true);
    try {
      await props.onDelete(host.id);
      props.onClose();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          props.onClose();
        }
      }}>
        <DialogContent className="participants-editor-dialog provider-host-dialog" showCloseButton={false}>
          <DialogHeader className="participants-editor-head">
            <div className="participants-editor-profile">
              <span className="participants-editor-title-block">
                <DialogTitle>{host ? host.label : t("Add provider")}</DialogTitle>
                <DialogDescription>
                  {t(host ? "Saved provider" : "A vendor endpoint reached through a local CLI with your own API key.")}
                </DialogDescription>
              </span>
              <DialogClose asChild>
                <IconButton label={t("Close provider editor")} icon={XIcon} />
              </DialogClose>
            </div>
          </DialogHeader>
          <div className="participants-editor-body provider-host-form">
            <FormRow label={t("Runs through")}>
              <AppSelect
                value={draft.cli}
                placeholder={t("Select CLI")}
                ariaLabel={t("Provider CLI")}
                options={CLI_PROVIDER_HOST_CLIS.map((cli) => ({ value: cli, label: CLI_LABELS[cli] }))}
                onValueChange={(value) => selectCli(value as CliProviderHostCli)}
              />
            </FormRow>
            <FormRow label={t("Vendor")}>
              <AppSelect
                value={draft.vendor}
                placeholder={t("Select vendor")}
                ariaLabel={t("Provider vendor")}
                options={vendors.map((vendor) => ({ value: vendor, label: cliProviderHostVendorLabel(vendor) }))}
                onValueChange={(value) => selectVendor(value as CliProviderHostVendor)}
              />
            </FormRow>
            <FormRow label={t("Name")}>
              <Input
                value={draft.label}
                aria-label={t("Provider name")}
                placeholder={cliProviderHostDefaultLabel(draft.vendor, draft.cli)}
                onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))}
              />
            </FormRow>
            <FormRow label={t("Endpoint URL")} hint={draft.vendor === "custom" ? (draft.cli === "codex-cli" ? t("Must speak the OpenAI Responses API.") : t("Must speak the Anthropic Messages API.")) : undefined}>
              <Input
                value={draft.baseUrl}
                aria-label={t("Provider endpoint URL")}
                placeholder={cliProviderHostDefaultBaseUrl(draft.vendor, draft.cli) || "https://"}
                spellCheck={false}
                onChange={(event) => setDraft((current) => ({ ...current, baseUrl: event.target.value }))}
              />
            </FormRow>
            <FormRow label={t("API key")} hint={host?.hasApiKey && draft.apiKey === undefined ? t("A key is stored. Paste a new one to replace it.") : t("Stored encrypted on this computer; never shown again.")}>
              <Input
                type="password"
                value={draft.apiKey ?? ""}
                aria-label={t("Provider API key")}
                placeholder={host?.hasApiKey ? "••••••••" : t("Paste the key")}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setDraft((current) => ({ ...current, apiKey: event.target.value }))}
              />
            </FormRow>
            {(error ?? (attempted ? validation : undefined)) && (
              <div className="inline-error participants-editor-error">{error ?? validation}</div>
            )}
          </div>
          <DialogFooter className="participants-editor-footer">
            {host && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="participants-editor-delete"
                disabled={saving || deleting}
                title={t("Remove this provider. Members bound to it stop running until they are bound to another provider.")}
                data-testid="provider-host-delete"
                onClick={() => setDeleteConfirmOpen(true)}
              >
                <TrashIcon size={14} aria-hidden />
                {t("Remove provider")}
              </Button>
            )}
            <DialogClose asChild>
              <Button type="button" variant="outline" size="sm" disabled={saving}>
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button type="button" size="sm" disabled={!canSave} data-testid="provider-host-save" onClick={() => void save()}>
              {t(saving ? "Saving..." : host ? "Save" : "Add provider")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {host && (
        <DeleteConfirmationDialog
          open={deleteConfirmOpen}
          title={t("Remove {name}?", { name: host.label })}
          description={t("Members bound to this provider stop running until you bind them to another provider. The stored API key is deleted.")}
          confirmLabel={t("Remove")}
          pending={deleting}
          onOpenChange={setDeleteConfirmOpen}
          onConfirm={deleteHost}
        />
      )}
    </>
  );
}
