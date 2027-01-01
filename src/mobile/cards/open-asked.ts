import type { Nav } from "../app/history";
import type { Asked } from "../view/cards";

/** Begins the id of the layer that asks her to sign a paper. */
export const TO_SIGN = "sign:";

/** Opens what waits for her: a paper in its own chat, where all it asks is answered, and a card over the chat she is in. */
export const openAsked = (nav: Nav, { id, paper, sign }: Asked): void => {
  if (paper) nav.go({ kind: "document", chatId: paper.chatId, documentId: paper.artifactId });
  else nav.show({ name: "requests", id: sign ? TO_SIGN + id : id });
};
