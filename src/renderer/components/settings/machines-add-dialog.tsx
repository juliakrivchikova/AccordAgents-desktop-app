import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { AwsDialog } from "./aws-dialog";

/** Machines → Remote → Add machine: where the new machine runs. On your AWS
 *  is the AWS setup; Remote VM gives a link for whoever creates it. */
export function AddMachineDialog(props: {
  open: boolean;
  /** The app keeps one AWS instance; with one there or being set up, it is
   *  not offered again, nor before the app knows whether there is one. */
  awsInstance: "checking" | "none" | "setting-up" | "ready";
  /** Why the app could not learn whether there is one. */
  awsError?: string;
  onAws: () => void;
  onRemoteVm: () => void;
  onClose: () => void;
}): JSX.Element {
  return (
    <AwsDialog
      open={props.open}
      title="Add a machine"
      description="Where should the new machine run?"
      testId="machines-add-dialog"
      onClose={props.onClose}
      actions={<Button type="button" variant="outline" size="sm" onClick={props.onClose}>Cancel</Button>}
    >
      <div className="flex flex-col rounded-ui-8 border border-ui-border">
        <MachineOption
          title="On your AWS"
          desc={props.awsInstance === "ready" ? "You already have an AWS instance. Open it in Remote."
            : props.awsInstance === "setting-up" ? "Your AWS instance is being set up. Its progress is in Remote."
            : props.awsInstance === "checking" ? props.awsError ?? <Delayed>Checking for your AWS instance…</Delayed>
            : "AccordAgents creates an instance in your AWS account. AWS bills it while it runs."}
          action="Set up…"
          disabled={props.awsInstance !== "none"}
          testId="machines-add-aws"
          onClick={props.onAws}
        />
        <div className="border-t border-ui-border-subtle" />
        <MachineOption
          title="Remote VM"
          desc="Someone creates it for you on their computer, with a link from you."
          action="Get link"
          testId="machines-add-remote-vm"
          onClick={props.onRemoteVm}
        />
      </div>
    </AwsDialog>
  );
}

function MachineOption(props: { title: string; desc: ReactNode; action: string; disabled?: boolean; testId: string; onClick: () => void }): JSX.Element {
  return (
    <div className="flex items-center gap-4 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-ui-13 font-medium text-ui-text">{props.title}</div>
        <div className="text-ui-12 text-ui-text-2">{props.desc}</div>
      </div>
      <Button type="button" variant="outline" size="sm" data-testid={props.testId} disabled={props.disabled} onClick={props.onClick}>
        {props.action}
      </Button>
    </div>
  );
}
