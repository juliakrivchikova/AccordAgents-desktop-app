/**
 * What a person can do and see on the phone, for the page the app has today.
 * The only part of the phone suite that knows that page: scenarios speak to
 * it, and the next app gets a driver of its own under the same scenarios.
 *
 * Its functions are named after what a person does or sees. A chat, a card, a
 * message is named by words that stand on it, never by an id. What reads
 * gives what is on the screen at this moment, so a scenario waits with
 * `eventually`; what acts waits itself, until a finger can land there.
 */
import { alerts } from "./phone-driver/alerts.mjs";
import { cards } from "./phone-driver/cards.mjs";
import { chat } from "./phone-driver/chat.mjs";
import { chats } from "./phone-driver/chats.mjs";
import { composer } from "./phone-driver/composer.mjs";
import { details } from "./phone-driver/details.mjs";
import { finger } from "./phone-driver/finger.mjs";
import { launch } from "./phone-driver/launch.mjs";
import { lockScreen } from "./phone-driver/lockScreen.mjs";
import { newChat } from "./phone-driver/newChat.mjs";
import { replies } from "./phone-driver/replies.mjs";
import { sessions } from "./phone-driver/sessions.mjs";

export function phoneDriver(page, place) {
  const app = launch(page, place);
  return Object.assign(app, ...[chats, chat, composer, cards, sessions, details, newChat, finger, replies, lockScreen, alerts].map((area) => area(page, app)));
}
