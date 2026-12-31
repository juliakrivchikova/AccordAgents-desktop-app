import { t, tc, useLocale } from "@/renderer/lib/i18n";
import type { HostedSizeLimits } from "../../../shared/types";
import { AppSelect, FormRow } from "../primitives";

export interface HostedSize {
  memoryGiB: number;
  cpus: number;
  diskGiB: number;
}

const MEMORY_STEPS = [2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512];
const DISK_STEPS = [20, 40, 60, 80, 100, 120, 160, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000];

/** The choices between the least and the most, with the current value and
 *  the bounds themselves among them. */
export function sizeOptions(steps: number[], min: number, max: number, current?: number): number[] {
  const values = new Set(steps.filter((value) => value >= min && value <= max));
  if (min <= max) { values.add(min); values.add(max); }
  if (current !== undefined) values.add(current);
  return [...values].sort((a, b) => a - b);
}

/** A first size for a new machine within what this Mac has free. */
export function sizeChoice(limits: HostedSizeLimits): HostedSize {
  const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, max));
  return {
    memoryGiB: clamp(8, limits.minMemoryGiB, Math.max(limits.minMemoryGiB, limits.maxMemoryGiB)),
    cpus: clamp(4, limits.minCpus, limits.maxCpus),
    diskGiB: clamp(100, limits.minDiskGiB, Math.max(limits.minDiskGiB, limits.maxDiskGiB))
  };
}

/** Memory, processors and disk side by side (A3, A7). */
export function HostedSizeFields(props: { limits: HostedSizeLimits; size: HostedSize; current?: HostedSize; onChange: (size: HostedSize) => void }): JSX.Element {
  useLocale();
  const { limits, size } = props;
  const cpus = Array.from({ length: Math.max(0, limits.maxCpus - limits.minCpus + 1) }, (_, index) => limits.minCpus + index);
  const field = (label: string, key: keyof HostedSize, values: number[], unit: (value: number) => string): JSX.Element => (
    <FormRow label={label}>
      <AppSelect value={String(size[key])} size="sm" placeholder={label} ariaLabel={label} testId={`hosted-size-${key}`}
        options={values.map((value) => ({ value: String(value), label: unit(value) }))}
        onValueChange={(value) => props.onChange({ ...size, [key]: Number(value) })} />
    </FormRow>
  );
  return (
    <div className="grid grid-cols-3 gap-3">
      {field(tc("machine", "Memory"), "memoryGiB", sizeOptions(MEMORY_STEPS, limits.minMemoryGiB, limits.maxMemoryGiB, props.current?.memoryGiB), (value) => `${value} GB`)}
      {field(t("Processors"), "cpus", cpus, (value) => value === 1 ? t("1 core") : t("{count} cores", { count: value }))}
      {field(t("Disk"), "diskGiB", sizeOptions(DISK_STEPS, limits.minDiskGiB, limits.maxDiskGiB, props.current?.diskGiB), (value) => `${value} GB`)}
    </div>
  );
}
