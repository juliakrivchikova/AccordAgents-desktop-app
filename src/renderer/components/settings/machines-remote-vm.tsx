import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CreateMachineInviteResult, MachineListResult, MachineRecord } from "../../../shared/machineLink";
import { cleanIpcError } from "../../lib/ipc-error";
import { useCopyFeedback } from "../primitives";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";

/**
 * Remote → Add machine → Remote VM → Get link (mockup B3): a new Server link
 * each time it opens, to send to whoever creates the VM. The machine made
 * with it appears in Remote once this computer accepts it.
 */
export function RemoteVmLinkDialog(props: { open: boolean; onClose: () => void }): JSX.Element {
  const [made, setMade] = useState<CreateMachineInviteResult>();
  const [error, setError] = useState<string>();
  const feedback = useCopyFeedback();
  useEffect(() => {
    if (!props.open) return;
    let alive = true;
    setMade(undefined);
    setError(undefined);
    void window.consensus.createMachineInvite()
      .then((result) => { if (alive) setMade(result); })
      .catch((failure: unknown) => { if (alive) setError(cleanIpcError(failure)); });
    return () => { alive = false; };
  }, [props.open]);
  return (
    <AwsDialog
      open={props.open}
      title="Link for your remote VM"
      description="Send this link to the person who creates the VM for you. When they create it with this link, it connects to your server and appears here."
      testId="machines-remote-vm-link"
      onClose={props.onClose}
      actions={<Button type="button" size="sm" data-testid="machines-remote-vm-link-done" onClick={props.onClose}>Done</Button>}
    >
      <div className="flex items-center gap-2">
        <Input readOnly value={made?.link ?? ""} placeholder={error ? "" : "Making the link…"} aria-label="Server link"
          data-testid="machines-remote-vm-link-value" onFocus={(event) => event.currentTarget.select()} />
        <Button type="button" variant="outline" size="sm" disabled={!made} data-testid="machines-remote-vm-link-copy"
          onClick={() => { if (made) void feedback.copy(made.link); }}>
          {feedback.result === "copied" ? "Copied" : feedback.result === "failed" ? "Copy failed" : "Copy"}
        </Button>
      </div>
      {error ? <div className="gen-row-error" role="alert">{error}</div>
        : <div className="text-ui-12 text-ui-text-2">The link works once and expires in 24 hours. It only lets one machine connect to your server.</div>}
    </AwsDialog>
  );
}

/** The remote VMs that joined by a Server link. */
export function remoteVms(list: MachineListResult | undefined): MachineRecord[] {
  return list?.machines.filter((machine) => machine.joinedByLink) ?? [];
}

/** A remote VM in Remote: its name, and whether it is connected now. */
export function RemoteVmRow(props: { machine: MachineRecord; connected: boolean }): JSX.Element {
  const { machine } = props;
  return (
    <Row testId={`machines-remote-vm-${machine.id}`} title={machine.name}
      desc={<span className="gen-aws-specs">
        <span>Remote VM</span>
        {props.connected ? <span data-testid={`machines-remote-vm-${machine.id}-state`}>Connected</span>
          : machine.lastSeenAt ? <span data-testid={`machines-remote-vm-${machine.id}-state`}>Offline</span>
          : <span data-testid={`machines-remote-vm-${machine.id}-state`}><AwsWaiting>Connecting to your server…</AwsWaiting></span>}
      </span>} />
  );
}
