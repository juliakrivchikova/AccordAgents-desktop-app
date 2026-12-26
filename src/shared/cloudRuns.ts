export const AWS_WORKER_ROOT_VOLUME_SIZE_GB_DEFAULT = 20;
export const AWS_WORKER_ROOT_VOLUME_SIZE_GB_MIN = 8;
export const AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX = 1024;
export const AWS_WORKER_ROOT_VOLUME_SIZE_GB_OPTIONS = [8, 16, 20, 32, 64, 128, 256] as const;
/** 4 GB: with less there is no room for the machine's browser beside its members. */
export const AWS_WORKER_INSTANCE_TYPE_DEFAULT = "t3.medium";
export const AWS_WORKER_INSTANCE_TYPE_OPTIONS = ["t3.small", "t3.medium", "t3.large", "t3.xlarge"] as const;
/** Processors and memory of each offered type, as AWS lists them. */
export const AWS_WORKER_INSTANCE_TYPE_SPECS: Record<(typeof AWS_WORKER_INSTANCE_TYPE_OPTIONS)[number], string> = {
  "t3.small": "2 vCPU · 2 GB RAM",
  "t3.medium": "2 vCPU · 4 GB RAM",
  "t3.large": "2 vCPU · 8 GB RAM",
  "t3.xlarge": "4 vCPU · 16 GB RAM"
};
/** What the system log clean-up on the instance trims the log to. */
export const AWS_DISK_JOURNAL_KEEP_BYTES = 200_000_000;

/** Validate deliberate input; normalization is only for older stored settings. */
export function awsRootVolumeSizeError(value: unknown): string | undefined {
  const size = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof size !== "number" || !Number.isInteger(size) || size < AWS_WORKER_ROOT_VOLUME_SIZE_GB_MIN || size > AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX
    ? `Enter a whole number from ${AWS_WORKER_ROOT_VOLUME_SIZE_GB_MIN} to ${AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX} GiB.`
    : undefined;
}

export function normalizeAwsInstanceType(value: unknown): string {
  if (typeof value !== "string") {
    return AWS_WORKER_INSTANCE_TYPE_DEFAULT;
  }
  const trimmed = value.trim();
  return /^[a-z0-9][a-z0-9.-]{1,48}$/.test(trimmed)
    ? trimmed
    : AWS_WORKER_INSTANCE_TYPE_DEFAULT;
}

export function normalizeAwsRootVolumeSizeGb(value: unknown): number {
  const numeric = numericValue(value);
  if (!Number.isFinite(numeric)) {
    return AWS_WORKER_ROOT_VOLUME_SIZE_GB_DEFAULT;
  }
  return clampRootVolumeSizeGb(numeric);
}

export function normalizeOptionalAwsRootVolumeSizeGb(value: unknown): number | undefined {
  const numeric = numericValue(value);
  if (!Number.isFinite(numeric)) {
    return undefined;
  }
  return clampRootVolumeSizeGb(numeric);
}

function numericValue(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    return Number(value);
  }
  return Number.NaN;
}

function clampRootVolumeSizeGb(value: number): number {
  return Math.max(
    AWS_WORKER_ROOT_VOLUME_SIZE_GB_MIN,
    Math.min(AWS_WORKER_ROOT_VOLUME_SIZE_GB_MAX, Math.floor(value))
  );
}
