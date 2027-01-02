import type { ReactNode } from "react";

import { useDelayedFlag } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** The words of a button, and the star in their place once what it does takes a while: nothing beside them moves. Its button is `relative`. */
export const ButtonWords = ({ isWaiting, children }: { isWaiting: boolean; children: ReactNode }): JSX.Element => {
  const isSlow = useDelayedFlag(isWaiting);
  return <><span className={cn(isSlow && "opacity-0")}>{children}</span>{isSlow && <Spinner size={14} className="absolute" />}</>;
};
