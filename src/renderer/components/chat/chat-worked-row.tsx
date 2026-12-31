import { useEffect, useState } from "react";
import { SparkleIcon } from "@phosphor-icons/react";
import { t, useLocale } from "@/renderer/lib/i18n";
import { formatWorkedDuration } from "../../../shared/timeWords";

export function WorkedRow({ workedMs }: { workedMs: number }): JSX.Element {
  useLocale();
  return (
    <div className="chat-worked-wrap">
      <div className="chat-worked">
        <SparkleIcon size={13} aria-hidden />
        <span>{t("Worked for {duration}", { duration: t(formatWorkedDuration(workedMs)) })}</span>
      </div>
    </div>
  );
}

/** Whole seconds since `startedAt`, counting up every second. */
export function useStreamingElapsedSeconds(startedAt: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const handle = globalThis.setInterval(() => setNow(Date.now()), 1000);
    const nodeTimer = handle as unknown as { unref?: () => void };
    nodeTimer.unref?.();
    return () => globalThis.clearInterval(handle);
  }, []);
  const startMs = new Date(startedAt).getTime();
  return Math.max(0, Math.floor((now - startMs) / 1000));
}
