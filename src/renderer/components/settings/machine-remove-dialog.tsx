import { t, useLocale } from "@/renderer/lib/i18n";
import { machineRemoveDescription, machineRemoveTitle } from "../../../shared/machineStartTexts";
import { useAsyncAction } from "../../lib/use-async-action";
import { AwsConfirmDialog } from "./aws-dialog";

/**
 * «Remove “X”?» for a remote VM (mockups v16 D7, D8): from its page and from
 * its start card. It says what happens to its disk: an encrypted VM erases it
 * itself when it is connected, and its server releases its key no more.
 */
export const MachineRemoveDialog = (props: {
  open: boolean;
  name: string;
  encrypted: boolean;
  online: boolean;
  testId: string;
  remove: () => Promise<unknown>;
  onRemoved?: () => void;
  onClose: () => void;
}): JSX.Element => {
  useLocale();
  const removal = useAsyncAction();
  const close = (): void => {
    removal.setError(undefined);
    props.onClose();
  };
  return (
    <AwsConfirmDialog open={props.open} title={t(machineRemoveTitle(props.name))} danger pending={removal.pending} error={removal.error ? t(removal.error) : undefined}
      description={t(machineRemoveDescription(props.encrypted, props.online))}
      confirmLabel={t("Remove")} testId={props.testId} onConfirm={() => void removal.run(async () => { await props.remove(); close(); props.onRemoved?.(); })} onClose={close} />
  );
};
