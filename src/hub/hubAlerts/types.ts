import type { StorageService } from "../../main/services/storage";
import type { UrgentAlertPhoneTest, UrgentAlertView } from "../../shared/urgentAlerts";
import type { AlertFetch } from "../alertChannels";
import type { HubOps } from "../hubOps";

export interface StoredTelegram {
  token: string;
  botUsername: string;
  chatId?: number;
  chatName?: string;
  connected: boolean;
  step?: "start" | "test";
  /** The code the owner's Start link carries (`/start <code>`). */
  startCode?: string;
  testNonce?: string;
  testMessageId?: number;
  error?: string;
  /** Telegram refused the last message to her chat (she blocked the bot,
   *  deleted the chat): kept apart from `error`, which stops the reader,
   *  since the bot still hears her; cleared by the next message that goes. */
  deliveryError?: string;
  /** The next update to read from this bot (so a restart reads nothing
   *  twice); kept with the bot, since another bot numbers its own. */
  offset?: number;
  /** The last test message (the connect check or Send test message). */
  lastTest?: { at: string; gotIt: boolean };
  /** The Got it of the newest Send test message: an older one's does not
   *  stand for it. */
  lastTestNonce?: string;
}

export interface StoredPhone {
  accountSid: string;
  authToken: string;
  from: string;
  to: string;
  trial: boolean;
  accountName?: string;
  error?: string;
  /** The last test call of exactly this account, number and phone. */
  lastTest?: UrgentAlertPhoneTest;
}

/** Whose account a call is placed with, from which number, to which. */
export type PhoneNumbers = Pick<StoredPhone, "accountSid" | "authToken" | "from" | "to">;

/** What a call was placed with. Kept with it, as the settings may change
 *  while it rings; the account's token is always the settings' own. */
export type CallNumbers = Pick<StoredPhone, "accountSid" | "from" | "to">;

/** A call on its way, as the server finds it again (phoneLine.ts). */
export interface PhoneCall extends CallNumbers {
  /** The server's own name of it, which its run in Studio carries. */
  ref: string;
  startedAt: number;
  /** Its run in Twilio Studio; absent while Twilio's answer to the start is
   *  missing, and on a plain call. `createdAt` is by Twilio's clock,
   *  `knownAt` by the server's; `ended`: it ended without placing a call. */
  run?: { flow: string; sid: string; createdAt: number; knownAt: number; ended?: boolean };
  /** Twilio's call, once known. */
  callSid?: string;
  /** Placed without Studio, which did not take it: no key is heard on it. */
  plain?: boolean;
  /** Times it was placed: again when nothing came of it. */
  starts?: number;
  /** Times it was looked at since it ended. */
  looksAfterEnd?: number;
}

/** A test call under way or just over (kept in memory: a test is for now). */
export interface PhoneTestRun {
  id: string;
  phone: PhoneNumbers;
  call: PhoneCall;
  result: UrgentAlertPhoneTest;
  startedAt: number;
}

export interface StoredSettings {
  version: 1;
  telegram?: StoredTelegram;
  phone?: StoredPhone;
  waitMinutes: number;
}

export interface AlertRecord {
  view: UrgentAlertView;
  conversationId: string;
  messageId: string;
  participantId: string;
  requester: string;
  /** How Telegram and the call name who raised it, when that is not its
   *  handle: a chat in the sessions view names a member by its task and the
   *  main session by nothing (""). */
  announcedAs?: string;
  chatTitle: string;
  text: string;
  requestKey: string;
  telegramChatId?: number;
  telegramMessageId?: number;
  /** The call being placed, ringing or connected now. */
  call?: PhoneCall;
  /** That call as servers before Studio calls kept it. */
  callSid?: string;
  /** The next call, in ms since the epoch, while one is due. */
  nextCallAt?: number;
}

export interface HubAlertsOptions {
  storage: StorageService;
  ops: HubOps;
  log?: (event: string, payload: Record<string, unknown>) => void;
  now?: () => Date;
  fetchImpl?: AlertFetch;
  telegramBaseUrl?: string;
  /** A stand-in for all of Twilio's services (local QA, tests). */
  twilioBaseUrl?: string;
  /** The server inside the app: alerts go out only while it runs. */
  embedded?: boolean;
  callPollMs?: number;
  /** Tests: how long a call nothing came of is looked for. */
  callLostMs?: number;
  callRetryMs?: number;
  /** Tests: how long the request for a test call waits for Twilio. */
  testPlacedMs?: number;
  /** Tests: how long a minute of the wait before a call is. */
  minuteMs?: number;
  telegramRetryMs?: number;
  telegramWaitSeconds?: number;
}
