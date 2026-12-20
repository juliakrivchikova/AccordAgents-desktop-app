import { useState } from "react";
import { machineRemoveDescription, machineRemoveTitle } from "../../../shared/machineStartTexts";
import { cleanIpcError } from "../../lib/ipc-error";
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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const close = (): void => {
    setError(undefined);
    props.onClose();
  };
  const confirm = async (): Promise<void> => {
    setPending(true);
    setError(undefined);
    try {
      await props.remove();
      close();
      props.onRemoved?.();
    } catch (failure) {
      setError(cleanIpcError(failure));
    } finally {
      setPending(false);
    }
  };
  return (
    <AwsConfirmDialog open={props.open} title={machineRemoveTitle(props.name)} danger pending={pending} error={error}
      description={machineRemoveDescription(props.encrypted, props.online)}
      confirmLabel="Remove" testId={props.testId} onConfirm={() => void confirm()} onClose={close} />
  );
};
