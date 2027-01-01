import type { Nav } from "../app/history";
import type { Asked } from "../view/cards";

/** Opens what waits for her: a paper in its own chat, where all it asks is answered, and a card over the chat she is in. */
export const openAsked = (nav: Nav, { card, paper }: Asked): void => {
  if (paper) nav.go({ kind: "document", chatId: paper.chatId, documentId: paper.artifactId });
  else nav.show({ name: "requests", id: card.id });
};
