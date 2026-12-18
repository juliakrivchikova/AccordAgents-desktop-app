import { rootHelper, type DiskPassHelper } from "./diskPass";

/**
 * An encrypted VM's kernel (agreement «шифрование диска виртуальных машин на
 * Mac», §11): a newer kernel boots once, on trial, at the machine's next
 * start; it becomes the one that boots only once the machine unlocked its
 * disk on it and its program reached its server. Anything short of that (a
 * panic, a start that does not reach its unlock, a hang its Mac's service
 * ends) starts the kernel before it again, since GRUB boots a trial once.
 *
 * The program says the running kernel works once it is in, then gives a
 * kernel installed since a trial (each dpkg run does so too) every hour.
 */

export const KERNEL_CHECK_MS = 60 * 60_000;

export function startKernelChecks(options: {
  helper?: DiskPassHelper;
  log: (event: string, data: Record<string, unknown>) => void;
  everyMs?: number;
}): () => void {
  const helper = options.helper ?? rootHelper();
  let stopped = false;
  const step = async (action: "kernel-confirm" | "kernel-trial"): Promise<void> => {
    try {
      const said = (await helper([action])).trim();
      if (said) options.log(`machine.${action}`, { message: said });
    } catch (error) {
      options.log(`machine.${action}.failed`, { message: error instanceof Error ? error.message : String(error) });
    }
  };
  void (async () => {
    await step("kernel-confirm");
    if (!stopped) await step("kernel-trial");
  })();
  const timer = setInterval(() => void step("kernel-trial"), options.everyMs ?? KERNEL_CHECK_MS);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
