import {
  MACHINE_CLAIM_KEPT_MS, MACHINE_INVITE_LIFETIME_MS, isMachineAwsProof, type HubMachineClaim, type HubMachineClaimRecord, type HubMachineClaimState,
  type HubMachineInvite
} from "../../shared/machineJoin";
import type { MachineDiskKeyRecord } from "../../shared/machineDiskKey";
import { machineDiskKeyClaimSql, machineDiskKeyRosterSql } from "./hubMachineDiskKeyStore";

/** On the User's server: the Server links the owner registered and the one
 *  machine that claimed each (shared/machineJoin.ts). */
export const HUB_MACHINE_JOIN_SCHEMA_SQL = `
  create table if not exists hub_machine_invites (
    invite_id text primary key,
    token_hash text not null unique,
    invite_json text not null,
    signature text not null,
    sealed_package text not null,
    expires_at text not null,
    created_at text not null,
    device_id text,
    claim_json text,
    claim_signature text,
    confirmation text,
    claimed_at text,
    state text check(state in ('pending', 'accepted', 'refused')),
    sealed_enrollment text,
    settled_at text,
    challenge text
  );
`;

interface Database {
  init(): Promise<void>;
  query<T>(sql: string): Promise<T[]>;
  execute(sql: string): Promise<void>;
}

export interface StoredMachineInvite {
  invite: HubMachineInvite;
  signature: string;
  sealedPackage: string;
  /** An AWS instance's: what its next proof signs. */
  challenge?: string;
  claim?: { deviceId: string; claimJson: string; claimSignature: string; confirmation: string; claimedAt: string; state: HubMachineClaimState; sealedEnrollment?: string };
}

interface Row {
  inviteJson: string; signature: string; sealedPackage: string; deviceId: string | null; claimJson: string | null; claimSignature: string | null;
  confirmation: string | null; claimedAt: string | null; state: HubMachineClaimState | null; sealedEnrollment: string | null; challenge: string | null;
}

/** An AWS instance's claim keeps its proof (JSON) where a link's keeps its
 *  confirmation. */
const COLUMNS = `invite_json as inviteJson, signature, sealed_package as sealedPackage, device_id as deviceId, claim_json as claimJson,
  claim_signature as claimSignature, confirmation, claimed_at as claimedAt, state, sealed_enrollment as sealedEnrollment, challenge`;

/** No page of claims is longer than this. */
const CLAIMS_PAGE_MAX = 200;

export class HubMachineJoinStore {
  private ready?: Promise<void>;

  constructor(private readonly database: Database) {}

  private async init(): Promise<void> {
    this.ready ??= (async () => {
      await this.database.init();
      await this.database.execute(HUB_MACHINE_JOIN_SCHEMA_SQL);
      // Tables made before AWS instances joined this way.
      const columns = await this.database.query<{ name: string }>("pragma table_info(hub_machine_invites);");
      if (!columns.some((column) => column.name === "challenge")) await this.database.execute("alter table hub_machine_invites add column challenge text;");
    })();
    try {
      await this.ready;
    } catch (error) {
      this.ready = undefined;
      throw error;
    }
  }

  /** An invite the owner signed, kept until a machine claims it or it lapses.
   *  What lapsed unclaimed, and claims nobody settled for a month, go. */
  async saveInvite(invite: HubMachineInvite, signature: string, sealedPackage: string, now: string, challenge?: string): Promise<void> {
    await this.init();
    const at = Date.parse(now);
    await this.database.execute(`
      insert into hub_machine_invites(invite_id, token_hash, invite_json, signature, sealed_package, expires_at, created_at, challenge)
        values (${quote(invite.inviteId)}, ${quote(invite.tokenHash)}, ${quote(JSON.stringify(invite))}, ${quote(signature)}, ${quote(sealedPackage)},
          ${quote(invite.expiresAt)}, ${quote(now)}, ${challenge ? quote(challenge) : "null"})
      on conflict(invite_id) do nothing;
      delete from hub_machine_invites where device_id is null and expires_at < ${quote(new Date(at - MACHINE_INVITE_LIFETIME_MS).toISOString())};
      begin immediate;
      delete from hub_machine_invites where device_id is not null and coalesce(settled_at, claimed_at) < ${quote(new Date(at - MACHINE_CLAIM_KEPT_MS).toISOString())};
      ${machineDiskKeyRosterSql(now)}
      commit;
    `);
  }

  async byTokenHash(tokenHash: string): Promise<StoredMachineInvite | undefined> {
    await this.init();
    const rows = await this.database.query<Row>(`select ${COLUMNS} from hub_machine_invites where token_hash = ${quote(tokenHash)};`);
    return rows[0] ? stored(rows[0]) : undefined;
  }

  /** One machine claims an unclaimed, unexpired invite; false when another
   *  claimed it first (or it lapsed). One statement, so two machines with the
   *  same link cannot both hold it. */
  async claim(inviteId: string, claim: HubMachineClaim, claimSignature: string, confirmation: string, now: string, diskKey?: MachineDiskKeyRecord): Promise<boolean> {
    await this.init();
    // A disk key record goes in with the claim, in its transaction, and only
    // when this statement is the one that claimed the link.
    const rows = await this.database.query<{ held: number }>(`
      begin immediate;
      update hub_machine_invites set device_id = ${quote(claim.deviceId)}, claim_json = ${quote(JSON.stringify(claim))},
          claim_signature = ${quote(claimSignature)}, confirmation = ${quote(confirmation)}, claimed_at = ${quote(now)}, state = 'pending'
        where invite_id = ${quote(inviteId)} and device_id is null and expires_at > ${quote(now)};
      ${diskKey ? machineDiskKeyClaimSql(claim.deviceId, diskKey, now,
        `exists (select 1 from hub_machine_invites where invite_id = ${quote(inviteId)} and device_id = ${quote(claim.deviceId)} and claimed_at = ${quote(now)})`) : ""}
      commit;
      select count(*) as held from hub_machine_invites where invite_id = ${quote(inviteId)} and device_id = ${quote(claim.deviceId)};
    `);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  /** What an AWS instance signs next, set by the owner while its invite is
   *  open or its claim waits; false when there is no such invite. */
  async setChallenge(inviteId: string, challenge: string): Promise<boolean> {
    await this.init();
    const rows = await this.database.query<{ held: number }>(`
      update hub_machine_invites set challenge = ${quote(challenge)}
        where invite_id = ${quote(inviteId)} and challenge is not null and (state is null or state = 'pending');
      select count(*) as held from hub_machine_invites where invite_id = ${quote(inviteId)} and challenge = ${quote(challenge)};
    `);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  /** An AWS instance's fresh proof for the challenge that stands now, for
   *  the claim it filed before. */
  async replaceProof(inviteId: string, deviceId: string, proof: string, challenge: string): Promise<void> {
    await this.init();
    await this.database.execute(`
      update hub_machine_invites set confirmation = ${quote(proof)}
        where invite_id = ${quote(inviteId)} and device_id = ${quote(deviceId)} and state = 'pending' and challenge = ${quote(challenge)};
    `);
  }

  /** The owner withdraws an invite nothing claimed; true when it is gone. */
  async revoke(inviteId: string): Promise<boolean> {
    await this.init();
    const rows = await this.database.query<{ kept: number }>(`
      delete from hub_machine_invites where invite_id = ${quote(inviteId)} and device_id is null;
      select count(*) as kept from hub_machine_invites where invite_id = ${quote(inviteId)};
    `);
    return Number(rows[0]?.kept ?? 0) === 0;
  }

  /** The claims the owner has not settled yet, oldest first. */
  async pendingClaims(): Promise<HubMachineClaimRecord[]> {
    await this.init();
    const rows = await this.database.query<Row>(`select ${COLUMNS} from hub_machine_invites where state = 'pending' order by claimed_at limit ${CLAIMS_PAGE_MAX};`);
    const records: HubMachineClaimRecord[] = [];
    for (const row of rows) {
      const kept = stored(row);
      if (!kept?.claim) continue;
      try {
        const base = {
          invite: kept.invite, inviteSignature: kept.signature, claim: JSON.parse(kept.claim.claimJson) as HubMachineClaim,
          claimSignature: kept.claim.claimSignature, state: kept.claim.state, claimedAt: kept.claim.claimedAt
        };
        if (kept.invite.proof === "aws") {
          const awsProof = JSON.parse(kept.claim.confirmation) as unknown;
          if (!isMachineAwsProof(awsProof) || !kept.challenge) continue;
          records.push({ ...base, awsProof, challenge: kept.challenge });
        } else {
          records.push({ ...base, confirmation: kept.claim.confirmation });
        }
      } catch {
        // An unreadable claim proves nothing; it waits until it is dropped.
      }
    }
    return records;
  }

  /** The owner settles a pending claim of the machine it names. Settling it
   *  the same way again is no change; true when the claim stands as asked. */
  async settle(inviteId: string, deviceId: string, outcome: "accepted" | "refused", sealedEnrollment: string | undefined, now: string): Promise<boolean> {
    await this.init();
    const rows = await this.database.query<{ settled: number }>(`
      begin immediate;
      update hub_machine_invites set state = ${quote(outcome)}, sealed_enrollment = ${sealedEnrollment ? quote(sealedEnrollment) : "null"}, settled_at = ${quote(now)}
        where invite_id = ${quote(inviteId)} and device_id = ${quote(deviceId)} and state = 'pending';
      -- A refused machine's disk key record goes with the refusal.
      ${machineDiskKeyRosterSql(now)}
      commit;
      select count(*) as settled from hub_machine_invites where invite_id = ${quote(inviteId)} and device_id = ${quote(deviceId)} and state = ${quote(outcome)};
    `);
    return Number(rows[0]?.settled ?? 0) === 1;
  }
}

function stored(row: Row): StoredMachineInvite | undefined {
  try {
    return {
      invite: JSON.parse(row.inviteJson) as HubMachineInvite, signature: row.signature, sealedPackage: row.sealedPackage,
      ...(row.challenge ? { challenge: row.challenge } : {}),
      ...(row.deviceId && row.claimJson && row.claimSignature && row.confirmation && row.claimedAt && row.state ? {
        claim: {
          deviceId: row.deviceId, claimJson: row.claimJson, claimSignature: row.claimSignature, confirmation: row.confirmation,
          claimedAt: row.claimedAt, state: row.state, ...(row.sealedEnrollment ? { sealedEnrollment: row.sealedEnrollment } : {})
        }
      } : {})
    };
  } catch {
    return undefined;
  }
}

function quote(value: string): string {
  // The sqlite3 shell reads statements line by line and a NUL ends a line.
  if (value.includes("\u0000")) throw new Error("A value with a NUL character cannot be stored.");
  return `'${value.replace(/'/g, "''")}'`;
}
