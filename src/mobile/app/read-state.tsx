import { useState } from "react";
import { failureIn, type Load } from "../data/load";
import { Button } from "../kit/button";
import { Empty, Loading } from "../kit/status";
import type { Failure } from "../protocol/failures";

interface ReadStateProps {
  /** "Loading chat". */
  loading: string;
  /** "This chat could not be opened". */
  failed: string;
  load: Load;
  onRetry: () => void;
}

/** In place of what is not on this phone yet: that it is being read, or why it was not. The tries the phone makes by itself leave the reason standing; her own Try again starts over. */
export const ReadState = ({ loading, failed, load, onRetry }: ReadStateProps): JSX.Element => {
  const failure = failureIn(load);
  const [past, setPast] = useState<Failure>();
  if (!failure || failure === past) return <Loading label={loading} />;
  const retry = (): void => {
    setPast(failure);
    onRetry();
  };
  return <Empty title={failed} note={failure.reason} action={<Button onClick={retry}>Try again</Button>} />;
};
