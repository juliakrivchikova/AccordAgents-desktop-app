import { statfs } from "node:fs/promises";
import os from "node:os";
import type { ThisMachineInfo } from "../../../shared/types";
import { runCommand } from "../command";

let measured: Promise<ThisMachineInfo> | undefined;

/** This computer for Settings → Machines. Read once: the hardware does not
 *  change while the app runs; a read that failed, even in part (a busy Mac
 *  timing system_profiler out), is tried again next time. */
export function readThisMachine(): Promise<ThisMachineInfo> {
  measured ??= measure().then(({ info, complete }) => {
    if (!complete) measured = undefined;
    return info;
  }, (error: unknown) => {
    measured = undefined;
    throw error;
  });
  return measured;
}

async function measure(): Promise<{ info: ThisMachineInfo; complete: boolean }> {
  const home = await statfs(os.homedir());
  const common = {
    memoryBytes: os.totalmem(),
    cores: os.cpus().length,
    diskBytes: home.blocks * home.bsize
  };
  if (process.platform !== "darwin") {
    return { info: { ...common, model: os.hostname(), chip: os.cpus()[0]?.model.trim() || undefined, canHostMachines: false }, complete: true };
  }
  const [hardware, appleSilicon, hypervisor] = await Promise.all([
    macHardware(),
    sysctl("hw.optional.arm64"),
    sysctl("kern.hv_support")
  ]);
  return {
    info: {
      ...common,
      model: hardware?.model ?? os.hostname(),
      chip: hardware?.chip,
      // An Intel Mac has no hw.optional.arm64 at all: that answer is final.
      canHostMachines: appleSilicon === "1" && hypervisor === "1" && supportsLimaVz(os.release())
    },
    complete: hardware !== undefined && hypervisor !== undefined
  };
}

/** The model and chip names as About This Mac shows them, undefined when the
 *  report could not be read; nothing else of it (it also holds the serial
 *  number) is kept. */
async function macHardware(): Promise<{ model?: string; chip?: string } | undefined> {
  const result = await runCommand("system_profiler", ["SPHardwareDataType", "-json"], { timeoutMs: 5_000, primeLoginShellEnv: false })
    .catch(() => undefined);
  if (!result || result.exitCode !== 0) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as { SPHardwareDataType?: Array<{ machine_name?: unknown; chip_type?: unknown }> };
    const entry = parsed.SPHardwareDataType?.[0];
    return {
      model: typeof entry?.machine_name === "string" && entry.machine_name.trim() ? entry.machine_name.trim() : undefined,
      chip: typeof entry?.chip_type === "string" && entry.chip_type.trim() ? entry.chip_type.trim() : undefined
    };
  } catch {
    return undefined;
  }
}

async function sysctl(name: string): Promise<string | undefined> {
  const result = await runCommand("sysctl", ["-n", name], { timeoutMs: 5_000, primeLoginShellEnv: false }).catch(() => undefined);
  return result?.exitCode === 0 ? result.stdout.trim() : undefined;
}

/** Lima's Apple Virtualization machines need macOS 13.5 (Darwin 22.6) or later. */
export function supportsLimaVz(darwinRelease: string): boolean {
  const [major = 0, minor = 0] = darwinRelease.split(".").map((part) => Number.parseInt(part, 10) || 0);
  return major > 22 || major === 22 && minor >= 6;
}
