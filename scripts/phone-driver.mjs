/**
 * What a person can do and see on the phone.
 *
 * It finds things as a person or a screen reader does: by role, by name, by a
 * heading, by the words on the screen; never by a class or a test id. What
 * the app gives no such sign for lacks it for a blind person too.
 */
import { cards } from "./phone-driver/cards.mjs";
import { chat } from "./phone-driver/chat.mjs";
import { chats } from "./phone-driver/chats.mjs";
import { composer } from "./phone-driver/composer.mjs";
import { details } from "./phone-driver/details.mjs";
import { finger } from "./phone-driver/finger.mjs";
import { launch } from "./phone-driver/launch.mjs";
import { members } from "./phone-driver/members.mjs";
import { newChat } from "./phone-driver/newChat.mjs";
import { replies } from "./phone-driver/replies.mjs";
import { sessions } from "./phone-driver/sessions.mjs";
import { settings } from "./phone-driver/settings.mjs";
import { urgent } from "./phone-driver/urgent.mjs";
import { lockScreen } from "./phone-driver/lockScreen.mjs";

export function phoneDriver(page, place) {
  const app = launch(page, place);
  return Object.assign(app, ...[chats, chat, replies, composer, newChat, members, sessions, details, urgent, cards, settings, finger, lockScreen].map((area) => area(page, app)));
}
