import { useState } from "react";
import { cleanIpcError } from "./ipc-error";

/** One action that waits on the main process: whether it runs, and the error
 *  it ended with (cleared when it runs again). */
export function useAsyncAction(): {
  pending: boolean;
  error: string | undefined;
  setError: (error: string | undefined) => void;
  run: (action: () => Promise<unknown>) => Promise<void>;
} {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(cleanIpcError(failure));
    } finally {
      setPending(false);
    }
  };
  return { pending, error, setError, run };
}
