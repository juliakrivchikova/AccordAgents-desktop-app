/**
 * What a person can do and see on the phone, for the new app (src/mobile in
 * React). The same names and the same promises as the driver of today's page
 * (phone-driver.mjs), so that the same scenarios prove both.
 *
 * It finds things as a person or a screen reader does: by role, by name, by a
 * heading, by the words on the screen; never by a class or a test id. What
 * the app gives no such sign for lacks it for a blind person too.
 */
import { cards } from "./phone-driver-next/cards.mjs";
import { chat } from "./phone-driver-next/chat.mjs";
import { chats } from "./phone-driver-next/chats.mjs";
import { composer } from "./phone-driver-next/composer.mjs";
import { details } from "./phone-driver-next/details.mjs";
import { finger } from "./phone-driver-next/finger.mjs";
import { launch } from "./phone-driver-next/launch.mjs";
import { members } from "./phone-driver-next/members.mjs";
import { newChat } from "./phone-driver-next/newChat.mjs";
import { replies } from "./phone-driver-next/replies.mjs";
import { sessions } from "./phone-driver-next/sessions.mjs";
import { settings } from "./phone-driver-next/settings.mjs";
import { urgent } from "./phone-driver-next/urgent.mjs";
import { lockScreen } from "./phone-driver/lockScreen.mjs";

export function phoneDriver(page, place) {
  const app = launch(page, place);
  return Object.assign(app, ...[chats, chat, replies, composer, newChat, members, sessions, details, urgent, cards, settings, finger, lockScreen].map((area) => area(page, app)));
}
