import {
  URGENT_ALERT_WAIT_MINUTES_MAX, URGENT_ALERT_WAIT_MINUTES_MIN, normalizePhoneNumber
} from "../../shared/urgentAlerts";
import type { AlertSettingsCarried, AlertSettingsCopy } from "../../shared/serverMove";
import { twilioCredentials } from "./twilioKeys";
import type { StoredSettings } from "./types";

const BOT_TOKEN = /^\d+:[A-Za-z0-9_-]{20,}$/;

/** The settings as they move to another server (shared/serverMove.ts):
 *  what is this server's own (its public address, a test under way, the
 *  errors it saw) stays behind. Only the computer that set it up reads it. */
export function settingsCopyOf(settings: StoredSettings, explicitWait: boolean): AlertSettingsCopy {
  const telegram = settings.telegram;
  const phone = settings.phone;
  return {
    ...(telegram ? {
      telegram: {
        token: telegram.token,
        botUsername: telegram.botUsername,
        connected: telegram.connected,
        ...(telegram.chatId !== undefined ? { chatId: telegram.chatId } : {}),
        ...(telegram.chatName ? { chatName: telegram.chatName } : {}),
        ...(telegram.offset !== undefined ? { offset: telegram.offset } : {}),
        ...(telegram.lastTest ? { lastTest: { ...telegram.lastTest } } : {})
      }
    } : {}),
    ...(phone ? {
      phone: {
        accountSid: phone.accountSid, authToken: phone.authToken, from: phone.from, to: phone.to, trial: phone.trial,
        ...(phone.accountName ? { accountName: phone.accountName } : {})
      }
    } : {}),
    ...(explicitWait ? { waitMinutes: settings.waitMinutes } : {})
  };
}

/**
 * Takes what a copy carries that this server has none of: a bot, a phone,
 * a wait the User chose. What she set here already is never replaced. A bot
 * connected to her chat comes connected (she does not press Start again);
 * one still being connected starts over, as a new connect does.
 */
export function carrySettings(current: StoredSettings, explicitWait: boolean, raw: unknown, startCode: () => string): AlertSettingsCarried {
  const copy = (raw && typeof raw === "object" ? raw : {}) as AlertSettingsCopy;
  const carried: AlertSettingsCarried = { telegram: false, phone: false, waitMinutes: false };
  const telegram = copy.telegram;
  if (!current.telegram && telegram && typeof telegram.token === "string" && BOT_TOKEN.test(telegram.token)) {
    const chatKnown = telegram.connected === true && typeof telegram.chatId === "number" && Number.isSafeInteger(telegram.chatId);
    current.telegram = chatKnown ? {
      token: telegram.token,
      botUsername: String(telegram.botUsername ?? "").slice(0, 200),
      chatId: telegram.chatId,
      connected: true,
      ...(typeof telegram.chatName === "string" && telegram.chatName ? { chatName: telegram.chatName.slice(0, 200) } : {}),
      ...(typeof telegram.offset === "number" && Number.isSafeInteger(telegram.offset) ? { offset: telegram.offset } : {}),
      ...(telegram.lastTest && typeof telegram.lastTest.at === "string" ? { lastTest: { at: telegram.lastTest.at, gotIt: telegram.lastTest.gotIt === true } } : {})
    } : { token: telegram.token, botUsername: String(telegram.botUsername ?? "").slice(0, 200), connected: false, step: "start", startCode: startCode() };
    carried.telegram = true;
  }
  const phone = copy.phone;
  const keys = phone ? twilioCredentials(phone.accountSid, phone.authToken) : undefined;
  const from = phone ? normalizePhoneNumber(String(phone.from ?? "")) : undefined;
  const to = phone ? normalizePhoneNumber(String(phone.to ?? "")) : undefined;
  if (!current.phone && keys && from && to) {
    current.phone = { ...keys, from, to, trial: phone?.trial === true, ...(typeof phone?.accountName === "string" && phone.accountName ? { accountName: phone.accountName.slice(0, 200) } : {}) };
    carried.phone = true;
  }
  const minutes = copy.waitMinutes;
  if (!explicitWait && typeof minutes === "number" && Number.isInteger(minutes) && minutes >= URGENT_ALERT_WAIT_MINUTES_MIN && minutes <= URGENT_ALERT_WAIT_MINUTES_MAX) {
    current.waitMinutes = minutes;
    carried.waitMinutes = true;
  }
  return carried;
}
