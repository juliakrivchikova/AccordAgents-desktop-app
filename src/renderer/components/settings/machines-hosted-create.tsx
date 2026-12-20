import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CheckIcon } from "@phosphor-icons/react";
import type {
  HostedCreateSnapshot, HostedCreateStepId, HostedLinkCheck, HostedPrepareSnapshot, HostedPrepareStepId, HostedSizeLimits
} from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import { AppSelect, FormRow } from "../primitives";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { SetupSteps } from "./setup-steps";
import { HostedSizeFields, sizeChoice, type HostedSize } from "./machines-hosted-size";

const STEPS_DESC = "Each step shows here as it runs. Hiding this window does not stop the setup.";

const PREPARE_LABEL: Record<HostedPrepareStepId, string> = {
  check: "Check this Mac",
  virtualization: "Virtualization",
  service: "Background service",
  network: "Network isolation"
};

/** Preparing this Mac, once before its first machine (mockup A2). */
export function HostedPrepareDialog(props: { snapshot: HostedPrepareSnapshot | undefined; open: boolean; onClose: () => void; onRetry: () => void }): JSX.Element | null {
  const { snapshot } = props;
  if (!snapshot) return null;
  const live = snapshot.phase === "running";
  const failed = snapshot.phase === "error";
  return (
    <AwsDialog open={props.open} title={failed ? "This Mac is not prepared" : "Preparing this Mac"} testId="hosted-prepare"
      dismissible={!live} onClose={props.onClose}
      description={failed ? snapshot.message : "Once, before the first machine. Then you choose the new machine’s system and size."}
      actions={live ? <Button type="button" variant="outline" size="sm" onClick={props.onClose}>Hide</Button> : failed ? <>
        <Button type="button" variant="outline" size="sm" onClick={props.onClose}>Close</Button>
        <Button type="button" size="sm" data-testid="hosted-prepare-retry" onClick={props.onRetry}>Try again</Button>
      </> : null}
    >
      <SetupSteps steps={snapshot.steps} label={(id) => PREPARE_LABEL[id as HostedPrepareStepId]} signIn={{}} later="" live={live} testId="hosted-prepare" />
    </AwsDialog>
  );
}

/** How long a checked link still works, as A3 says it. */
function linkLife(expiresAt: string): string {
  const hours = Math.floor((Date.parse(expiresAt) - Date.now()) / 3_600_000);
  return hours >= 1 ? `the link works for ${hours} more hour${hours === 1 ? "" : "s"}` : "the link works for less than an hour";
}

/**
 * Create a machine (mockup A3): the Server link, checked with its server as
 * it is pasted, a name, the system and a size within what this Mac has free.
 */
export function HostedCreateDialog(props: { open: boolean; onClose: () => void; onCreated: (snapshot: HostedCreateSnapshot) => void }): JSX.Element {
  const [link, setLink] = useState("");
  const [check, setCheck] = useState<HostedLinkCheck | "checking">();
  const [name, setName] = useState("");
  // Typed by the User: a link checked later does not replace it.
  const named = useRef(false);
  const [limits, setLimits] = useState<HostedSizeLimits>();
  const [size, setSize] = useState<HostedSize>();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const asked = useRef(0);

  useEffect(() => {
    if (!props.open) return;
    setLink(""); setCheck(undefined); setName(""); named.current = false; setError(undefined); setSize(undefined); setLimits(undefined);
    void window.consensus.getHostedSizeLimits().then((next) => { setLimits(next); setSize(sizeChoice(next)); })
      .catch((failure: unknown) => setError(cleanIpcError(failure)));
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
        if (result.ok && !named.current) setName(result.ownerName);
      }).catch((failure: unknown) => { if (asked.current === mine) setCheck({ ok: false, error: cleanIpcError(failure) }); });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [link]);

  const checked = check && check !== "checking" && check.ok ? check : undefined;
  const create = async (): Promise<void> => {
    if (!checked || !size) return;
    setCreating(true);
    setError(undefined);
    try {
      props.onCreated(await window.consensus.createHostedMachine({ link: link.trim(), name: name.trim(), ...size }));
    } catch (failure) {
      setError(cleanIpcError(failure));
    } finally {
      setCreating(false);
    }
  };
  const room = !limits ? undefined
    : limits.maxMemoryGiB < limits.minMemoryGiB ? "This Mac has no memory free for another machine."
      : limits.maxDiskGiB < limits.minDiskGiB ? `This Mac has no disk space free for another machine: it needs ${limits.minDiskGiB} GB.` : undefined;
  return (
    <AwsDialog open={props.open} title="Create a machine" testId="hosted-create" busy={creating} onClose={props.onClose}
      description="An isolated machine on this Mac. It connects to the server from the link."
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={creating} onClick={props.onClose}>Cancel</Button>
        <Button type="button" size="sm" data-testid="hosted-create-submit" disabled={!checked || !name.trim() || !size || Boolean(room) || creating}
          onClick={() => void create()}>Create machine</Button>
      </>}
    >
      <div className="flex flex-col gap-4">
        <FormRow label="Server link" htmlFor="hosted-create-link">
          <Input id="hosted-create-link" value={link} placeholder="Paste the link to the server" autoComplete="off" spellCheck={false}
            data-testid="hosted-create-link" onChange={(event) => setLink(event.target.value)} />
        </FormRow>
        {check === "checking" ? <p className="text-xs text-muted-foreground"><AwsWaiting>Checking the link…</AwsWaiting></p>
          : checked ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="hosted-create-link-ok">
            <CheckIcon className="size-3.5 shrink-0" aria-hidden />{checked.ownerName}’s server · {linkLife(checked.expiresAt)}</p>
          : check && !check.ok ? <div className="gen-row-error" data-testid="hosted-create-link-error">{check.error}</div> : null}
        <FormRow label="Name" htmlFor="hosted-create-name">
          <Input id="hosted-create-name" value={name} maxLength={60} data-testid="hosted-create-name"
            onChange={(event) => { setName(event.target.value); named.current = true; }} />
        </FormRow>
        <FormRow label="System">
          <AppSelect value="ubuntu" options={[{ value: "ubuntu", label: "Linux · Ubuntu 24.04" }]} placeholder="System" size="sm"
            ariaLabel="System" onValueChange={() => undefined} />
        </FormRow>
        {limits && size && !room ? <HostedSizeFields limits={limits} size={size} onChange={setSize} /> : null}
        {limits && !room ? <p className="text-xs leading-relaxed text-muted-foreground" data-testid="hosted-create-free">
          Free on this Mac: {limits.maxMemoryGiB} GB memory · {limits.maxDiskGiB} GB disk.</p> : null}
        {room ? <div className="gen-row-error">{room}</div> : null}
        {error ? <div className="gen-row-error" role="alert" data-testid="hosted-create-error">{error}</div> : null}
      </div>
    </AwsDialog>
  );
}

const CREATE_LABEL: Record<HostedCreateStepId, (owner: string) => string> = {
  create: () => "Create the machine",
  system: () => "Install Ubuntu 24.04",
  encrypt: () => "Encrypt the disk",
  program: () => "Cloud program and tools",
  confirm: (owner) => `${owner} confirms the start`,
  connect: (owner) => `Connect to ${owner}’s server`
};

/** Creating one machine (mockup A4). Hiding it leaves the creation running. */
export function HostedCreatingDialog(props: { snapshot: HostedCreateSnapshot | undefined; open: boolean; onClose: () => void }): JSX.Element | null {
  const { snapshot } = props;
  if (!snapshot) return null;
  const live = snapshot.phase === "running";
  const failed = snapshot.phase === "error";
  const owner = snapshot.ownerName;
  const label = (id: string): string => CREATE_LABEL[id as HostedCreateStepId](owner);
  return (
    <AwsDialog open={props.open} title={failed ? "The machine was not created" : live ? `Creating ${snapshot.name}’s machine` : `${snapshot.name}’s machine is ready`}
      testId="hosted-creating" dismissible={!live} onClose={props.onClose}
      description={live ? `Linux · ${snapshot.memoryGiB} GB · ${snapshot.cpus} cores · ${snapshot.diskGiB} GB` : <span data-testid="hosted-creating-message">{snapshot.message}</span>}
      note={live ? STEPS_DESC : undefined}
      actions={<Button type="button" variant={live ? "outline" : "default"} size="sm" data-testid="hosted-creating-close" onClick={props.onClose}>
        {live ? "Hide" : failed ? "Close" : "Done"}
      </Button>}
    >
      <SetupSteps steps={snapshot.steps} label={label} signIn={{}} later="" live={live} testId="hosted-creating" />
      {failed ? null : <p className="text-xs text-muted-foreground">Then {owner} sees the machine in AccordAgents and signs in to Claude Code and Codex there.</p>}
    </AwsDialog>
  );
}
