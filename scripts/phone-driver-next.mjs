/**
 * What a person can do and see on the phone, for the new app (src/mobile in
 * React). The same names and the same promises as the driver of today's page
 * (phone-driver.mjs), so that the same scenarios prove both.
 *
 * It finds things as a person or a screen reader does: by role, by name, by a
 * heading, by the words on the screen; never by a class or a test id. What
 * the app gives no such sign for lacks it for a blind person too.
 */
import { finger } from "./phone-driver-next/finger.mjs";
import { launch } from "./phone-driver-next/launch.mjs";
import { lockScreen } from "./phone-driver/lockScreen.mjs";

export function phoneDriver(page, place) {
  const app = launch(page, place);
  return Object.assign(app, ...[finger, lockScreen].map((area) => area(page, app)));
}
