import { useState } from "react";
import { failureIn, type Load } from "../data/load";
import { Button } from "../kit/button";
import { Empty, Loading } from "../kit/status";

interface ReadStateProps {
  /** "Loading chat". */
  loading: string;
  /** "This chat could not be opened". */
  failed: string;
  load: Load;
  /** Until the first answer or failure. */
  onRetry: () => Promise<void>;
}

/** In place of what is not on this phone yet: that it is being read, or why it was not. The tries the phone makes by itself leave the reason standing; her own Try again starts over. */
export const ReadState = ({ loading, failed, load, onRetry }: ReadStateProps): JSX.Element => {
  const failure = failureIn(load);
  const [isTrying, setTrying] = useState(false);
  if (!failure || isTrying) return <Loading label={loading} />;
  const retry = async (): Promise<void> => {
    setTrying(true);
    await onRetry();
    setTrying(false);
  };
  return <Empty title={failed} note={failure.reason} action={<Button onClick={() => void retry()}>Try again</Button>} />;
};
