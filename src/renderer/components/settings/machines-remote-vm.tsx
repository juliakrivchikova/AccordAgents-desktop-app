import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CreateMachineInviteResult, MachineListResult, MachineRecord } from "../../../shared/machineLink";
import { cleanIpcError } from "../../lib/ipc-error";
import { useCopyFeedback } from "../primitives";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";

/** A Server link being made, made, or refused. */
export type RemoteVmLink = { state: "making" } | { state: "made"; made: CreateMachineInviteResult } | { state: "failed"; error: string };

/**
 * Get link: a new link each time, made when it is asked for (a link works
 * once). An answer that comes after the dialog was closed or asked again is
 * dropped.
 */
export function useRemoteVmLink(): { link: RemoteVmLink | undefined; open: () => void; close: () => void } {
  const [link, setLink] = useState<RemoteVmLink>();
  const asked = useRef(0);
  const open = (): void => {
    const mine = ++asked.current;
    setLink({ state: "making" });
    void window.consensus.createMachineInvite()
      .then((made) => { if (asked.current === mine) setLink({ state: "made", made }); })
      .catch((failure: unknown) => { if (asked.current === mine) setLink({ state: "failed", error: cleanIpcError(failure) }); });
  };
  const close = (): void => { asked.current++; setLink(undefined); };
  return { link, open, close };
}

/** Remote → Add machine → Remote VM → Get link (mockup B3). The machine made
 *  with it appears in Remote once this computer accepts it. */
export function RemoteVmLinkDialog(props: { link: RemoteVmLink | undefined; onClose: () => void }): JSX.Element {
  const feedback = useCopyFeedback();
  const made = props.link?.state === "made" ? props.link.made : undefined;
  const error = props.link?.state === "failed" ? props.link.error : undefined;
  return (
    <AwsDialog
      open={Boolean(props.link)}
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
