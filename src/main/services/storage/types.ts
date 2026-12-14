/** This device's ed25519 identity (see deviceIdentity.ts). */
export interface DeviceIdentityRecord {
  originId: string;
  keyId: string;
  publicKeyDerBase64: string;
  privateKeyDerBase64: string;
  createdAt: string;
}

/** A message as storage writes it: its position, id, creation time, the sha1
 *  of its JSON, which is what decides whether the row changed since the last
 *  save, and that JSON when the caller still has it. A row without `json` is
 *  serialized again from the message at its index when it must be written. */
export interface SavedMessageRow {
  index: number;
  id: string;
  createdAt: string;
  json?: string;
  hash: string;
}

export interface StorageServiceOptions {
  dbPath?: string;
  sqliteExecutable?: string;
}

/** A User message or a member's reply written since a moment, as the daily
 *  usage signal counts it (StorageService.listChatActivitySince). A reply's
 *  text is there only when it failed or was stopped, to tell the class of the
 *  failure; otherwise only whether it has any. */
export interface ChatActivityRow {
  conversationId: string;
  createdAt: string;
  role?: unknown;
  status?: unknown;
  hidden?: unknown;
  request?: unknown;
  turnContinues?: unknown;
  terminalReason?: unknown;
  recovered?: unknown;
  recoveredAt?: unknown;
  turnStartedAt?: unknown;
  workedMs?: unknown;
  content?: unknown;
  hasContent?: unknown;
  /** The member that wrote it: what tells its provider family. */
  memberKind?: unknown;
  memberHostId?: unknown;
  memberHostVendor?: unknown;
}

/** One chat member's fields the usage signals read: its provider, role and
 *  saved member, and how many behavior rules it has. Nothing here is sent;
 *  the signals reduce it to families, counts and the app's own role ids. */
export interface ChatMemberProviderRow {
  kind?: unknown;
  hostId?: unknown;
  hostVendor?: unknown;
  roleConfigId?: unknown;
  participantConfigId?: unknown;
  handle?: unknown;
  behaviorRuleCount?: number;
}
