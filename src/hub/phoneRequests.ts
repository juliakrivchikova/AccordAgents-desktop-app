import type { MobileControlCard } from "../shared/mobileControlCards";

/** The cards a chat's page carries of those that wait, newest first: so many requests, where a paper that asks is one with all
 *  its questions, as the phone shows it. Without some of them it would say too few. `requests`: how many there are. */
export function newestRequests(waiting: readonly MobileControlCard[], max: number): { cards: MobileControlCard[]; requests: number } {
  const requests = new Set<string>();
  const cards = waiting.filter((card) => {
    const request = (card.blocksTask?.paper ?? card.blocksTask?.otherChatPaper)?.artifactId ?? card.id;
    if (requests.size === max && !requests.has(request)) return false;
    requests.add(request);
    return true;
  });
  return { cards, requests: requests.size };
}
