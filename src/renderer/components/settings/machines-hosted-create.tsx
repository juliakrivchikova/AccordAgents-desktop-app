import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CheckIcon } from "@phosphor-icons/react";
import { t, tc, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import type {
  HostedCreateSnapshot, HostedCreateStepId, HostedLinkCheck, HostedPrepareSnapshot, HostedPrepareStepId, HostedSizeLimits
} from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import { useAsyncAction } from "../../lib/use-async-action";
import { AppSelect, FormRow } from "../primitives";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { SetupSteps } from "./setup-steps";
import { HostedSizeFields, sizeChoice, type HostedSize } from "./machines-hosted-size";

const STEPS_DESC = "Each step shows here as it runs. Hiding this window does not stop the setup.";

const PREPARE_LABEL: Record<HostedPrepareStepId, AppText> = {
  check: "Check this Mac",
  virtualization: "Virtualization",
  service: "Background service",
  network: "Network isolation"
};

/** Preparing this Mac, once before its first machine (mockup A2). */
export function HostedPrepareDialog(props: { snapshot: HostedPrepareSnapshot | undefined; open: boolean; onClose: () => void; onRetry: () => void }): JSX.Element | null {
  useLocale();
  const { snapshot } = props;
  if (!snapshot) return null;
  const live = snapshot.phase === "running";
  const failed = snapshot.phase === "error";
  return (
    <AwsDialog open={props.open} title={failed ? t("This Mac is not prepared") : t("Preparing this Mac")} testId="hosted-prepare"
      dismissible={!live} onClose={props.onClose}
      description={failed ? tMessage(snapshot.message) : t("Once, before the first machine. Then the new machine’s system and size are chosen.")}
      actions={live ? <Button type="button" variant="outline" size="sm" onClick={props.onClose}>{t("Hide")}</Button> : failed ? <>
        <Button type="button" variant="outline" size="sm" onClick={props.onClose}>{t("Close")}</Button>
        <Button type="button" size="sm" data-testid="hosted-prepare-retry" onClick={props.onRetry}>{t("Try again")}</Button>
      </> : null}
    >
      <SetupSteps steps={snapshot.steps} label={(id) => t(PREPARE_LABEL[id as HostedPrepareStepId])} signIn={{}} later="" live={live} testId="hosted-prepare" />
    </AwsDialog>
  );
}

/** No disk for a machine on this Mac: how much to free, and why. */
function diskShort(limits: HostedSizeLimits): string {
  return limits.heldDiskGiB
    ? t("Not enough disk space: free about {freeMore} GB more on this Mac. A machine needs at least {min} GB, {held} GB is held for the disks of the machines here, and {reserve} GB always stays free for macOS.", {
      freeMore: limits.freeMoreDiskGiB,
      min: limits.minDiskGiB,
      held: limits.heldDiskGiB,
      reserve: limits.reserveDiskGiB
    })
    : t("Not enough disk space: free about {freeMore} GB more on this Mac. A machine needs at least {min} GB, and {reserve} GB always stays free for macOS.", {
      freeMore: limits.freeMoreDiskGiB,
      min: limits.minDiskGiB,
      reserve: limits.reserveDiskGiB
    });
}

/** How long a checked link still works, as A3 says it. */
function linkLife(expiresAt: string): string {
  const hours = Math.floor((Date.parse(expiresAt) - Date.now()) / 3_600_000);
  if (hours < 1) return t("the link works for less than an hour");
  return hours === 1 ? t("the link works for 1 more hour") : t("the link works for {hours} more hours", { hours });
}

/**
 * Create a machine (mockup A3): the Server link, checked with its server as
 * it is pasted, a name, the system and a size within what this Mac has free.
 * The name is only what the User types: nothing fills it in (2026-12-20).
 */
export function HostedCreateDialog(props: { open: boolean; onClose: () => void; onCreated: (snapshot: HostedCreateSnapshot) => void }): JSX.Element {
  useLocale();
  const [link, setLink] = useState("");
  const [check, setCheck] = useState<HostedLinkCheck | "checking">();
  const [name, setName] = useState("");
  const [limits, setLimits] = useState<HostedSizeLimits>();
  const [size, setSize] = useState<HostedSize>();
  const creation = useAsyncAction();
  const asked = useRef(0);

  useEffect(() => {
    if (!props.open) return;
    setLink(""); setCheck(undefined); setName(""); creation.setError(undefined); setSize(undefined); setLimits(undefined);
    void window.consensus.getHostedSizeLimits().then((next) => { setLimits(next); setSize(sizeChoice(next)); })
      .catch((failure: unknown) => creation.setError(cleanIpcError(failure)));
  }, [props.open]);

  // The link is checked once the User stops typing; a later paste wins.
  useEffect(() => {
    const text = link.trim();
    const mine = ++asked.current;
    if (!text) { setCheck(undefined); return undefined; }
    setCheck("checking");
    const timer = window.setTimeout(() => {
      void window.consensus.checkHostedLink(text).then((result) => {
        if (asked.current !== mine) return;
        setCheck(result);
      }).catch((failure: unknown) => { if (asked.current === mine) setCheck({ ok: false, error: cleanIpcError(failure) }); });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [link]);

  const checked = check && check !== "checking" && check.ok ? check : undefined;
  const create = (): void => {
    if (checked && size) void creation.run(async () => props.onCreated(await window.consensus.createHostedMachine({ link: link.trim(), name: name.trim(), ...size })));
  };
  const room = !limits ? undefined
    : limits.maxMemoryGiB < limits.minMemoryGiB ? t("This Mac has no memory free for another machine.")
      : limits.maxDiskGiB < limits.minDiskGiB ? diskShort(limits) : undefined;
  const systemLabel = tc("machine", "System");
  return (
    <AwsDialog open={props.open} title={t("Create a machine")} testId="hosted-create" busy={creation.pending} onClose={props.onClose}
      description={t("An isolated machine on this Mac. It connects to the server from the link.")}
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={creation.pending} onClick={props.onClose}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="hosted-create-submit" disabled={!checked || !name.trim() || !size || Boolean(room) || creation.pending}
          onClick={create}>{t("Create machine")}</Button>
      </>}
    >
      <div className="flex flex-col gap-4">
        <FormRow label={t("Server link")} htmlFor="hosted-create-link">
          <Input id="hosted-create-link" value={link} placeholder={t("Paste the link to the server")} autoComplete="off" spellCheck={false}
            data-testid="hosted-create-link" onChange={(event) => setLink(event.target.value)} />
        </FormRow>
        {check === "checking" ? <p className="text-xs text-muted-foreground"><AwsWaiting>{t("Checking the link…")}</AwsWaiting></p>
          : checked ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="hosted-create-link-ok">
            <CheckIcon className="size-3.5 shrink-0" aria-hidden />{t("Link checked")} · {linkLife(checked.expiresAt)}</p>
          : check && !check.ok ? <div className="gen-row-error" data-testid="hosted-create-link-error">{tMessage(check.error)}</div> : null}
        <FormRow label={t("Name")} htmlFor="hosted-create-name">
          <Input id="hosted-create-name" value={name} maxLength={60} data-testid="hosted-create-name"
            onChange={(event) => setName(event.target.value)} />
        </FormRow>
        <FormRow label={systemLabel}>
          <AppSelect value="ubuntu" options={[{ value: "ubuntu", label: "Linux · Ubuntu 24.04" }]} placeholder={systemLabel} size="sm"
            ariaLabel={systemLabel} onValueChange={() => undefined} />
        </FormRow>
        {limits && size && !room ? <HostedSizeFields limits={limits} size={size} onChange={setSize} /> : null}
        {limits && !room ? <p className="text-xs leading-relaxed text-muted-foreground" data-testid="hosted-create-free">
          {t("Free on this Mac: {memory} GB memory · {disk} GB disk.", { memory: limits.maxMemoryGiB, disk: limits.maxDiskGiB })}</p> : null}
        {room ? <div className="gen-row-error">{room}</div> : null}
        {creation.error ? <div className="gen-row-error" role="alert" data-testid="hosted-create-error">{tMessage(creation.error)}</div> : null}
      </div>
    </AwsDialog>
  );
}

const CREATE_LABEL: Record<HostedCreateStepId, AppText> = {
  create: "Create the machine",
  system: "Install Ubuntu 24.04",
  encrypt: "Encrypt the disk",
  program: "Cloud program and tools",
  confirm: "Start confirmation",
  connect: "Connect to the server"
};

/** Creating one machine (mockup A4). Hiding it leaves the creation running. */
export function HostedCreatingDialog(props: { snapshot: HostedCreateSnapshot | undefined; open: boolean; onClose: () => void }): JSX.Element | null {
  useLocale();
  const { snapshot } = props;
  if (!snapshot) return null;
  const live = snapshot.phase === "running";
  const failed = snapshot.phase === "error";
  const label = (id: string): string => t(CREATE_LABEL[id as HostedCreateStepId]);
  return (
    <AwsDialog open={props.open} title={failed ? t("The machine was not created") : live ? t("Creating “{name}”", { name: snapshot.name }) : t("“{name}” is ready", { name: snapshot.name })}
      testId="hosted-creating" dismissible={!live} onClose={props.onClose}
      description={live ? t("Linux · {memory} GB · {cpus} cores · {disk} GB", { memory: snapshot.memoryGiB, cpus: snapshot.cpus, disk: snapshot.diskGiB }) : <span data-testid="hosted-creating-message">{tMessage(snapshot.message)}</span>}
      note={live ? t(STEPS_DESC) : undefined}
      actions={<Button type="button" variant={live ? "outline" : "default"} size="sm" data-testid="hosted-creating-close" onClick={props.onClose}>
        {live ? t("Hide") : failed ? t("Close") : t("Done")}
      </Button>}
    >
      <SetupSteps steps={snapshot.steps} label={label} signIn={{}} later="" live={live} testId="hosted-creating" />
      {failed ? null : <p className="text-xs text-muted-foreground">{t("Then the machine shows in AccordAgents on the computer that owns the server, and its setup is finished there.")}</p>}
    </AwsDialog>
  );
}
