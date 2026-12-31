import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { AwsDialog } from "./aws-dialog";

/** Machines → Remote → Add machine: where the new machine runs. On AWS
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
  useLocale();
  return (
    <AwsDialog
      open={props.open}
      title={t("Add a machine")}
      description={t("Where should the new machine run?")}
      testId="machines-add-dialog"
      onClose={props.onClose}
      actions={<Button type="button" variant="outline" size="sm" onClick={props.onClose}>{t("Cancel")}</Button>}
    >
      <div className="flex flex-col rounded-ui-8 border border-ui-border">
        <MachineOption
          title={t("On AWS")}
          desc={props.awsInstance === "ready" ? t("An AWS instance is already set up. It is in Remote.")
            : props.awsInstance === "setting-up" ? t("The AWS instance is being set up. Its progress is in Remote.")
            : props.awsInstance === "checking" ? (props.awsError ? tMessage(props.awsError) : <Delayed>{t("Checking for an AWS instance…")}</Delayed>)
            : t("AccordAgents creates an instance in the AWS account. AWS bills it while it runs.")}
          action={t("Set up…")}
          disabled={props.awsInstance !== "none"}
          testId="machines-add-aws"
          onClick={props.onAws}
        />
        <div className="border-t border-ui-border-subtle" />
        <MachineOption
          title={t("Remote VM")}
          desc={t("Created on another computer with a Server link from here.")}
          action={t("Get link")}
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
