/**
 * What a message says while its member runs and has written nothing yet. Phones
 * and servers of other versions know such a message by these very words
 * (mobileTimeline.ts, hubPhoneState.ts, mobile/protocol/timeline.ts): changing
 * them would show the words as if the member had written them.
 */
export const runningReplyText = (participantLabel?: string): string => {
  const label = participantLabel?.trim();
  return label ? `${label} is running...` : "Running...";
};
