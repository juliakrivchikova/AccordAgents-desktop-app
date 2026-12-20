import {
  MACHINE_KEY_EVENT_KEPT_MS, MACHINE_START_CONFIRMATION_MS, type MachineDiskKeyRecord
} from "../../shared/machineDiskKey";

/**
 * On the User's server: each virtual machine's wrapped disk key, the starts
 * that wait for the owner, what was released and when, and copies that tried
 * to start (shared/machineDiskKey.ts). Kept apart from the claims, so a
 * claim's JSON never carries C or K⊕W.
 */
export const MACHINE_DISK_KEY_SCHEMA_SQL = `
  create table if not exists hub_machine_disk_key_machines (
    device_id text primary key,
    created_at text not null,
    -- Set once the machine is on the owner's roster: from then on it leaving
    -- the roster is its removal.
    on_roster_at text,
    last_release_address text
  );
  create table if not exists hub_machine_disk_keys (
    device_id text not null,
    generation integer not null,
    confirm_key text not null,
    wrapped_key text not null,
    pending integer not null default 0,
    created_at text not null,
    primary key(device_id, generation)
  );
  create table if not exists hub_machine_disk_key_releases (
    seq integer primary key autoincrement,
    device_id text not null,
    generation integer not null,
    at text not null,
    address text not null
  );
  -- One start per machine: a new one replaces the one before.
  create table if not exists hub_machine_starts (
    request_id text primary key,
    device_id text not null unique,
    start_hash text not null,
    address text not null,
    requested_at text not null,
    polled_at text not null,
    confirmed_at text,
    confirmed_by text,
    released_at text
  );
  create table if not exists hub_machine_key_events (
    event_id text primary key,
    device_id text not null,
    kind text not null,
    start_hash text not null,
    at text not null,
    address text not null,
    -- Read by the owner (Got it): kept until it ages out, so the same copy
    -- trying again is not told about a second time.
    read_at text,
    unique(device_id, kind, start_hash)
  );
  -- The owner removed the machine from a phone: its key is gone, and her
  -- computer finishes the removal (the roster) when it is next on.
  create table if not exists hub_machine_removals (
    device_id text primary key,
    requested_at text not null,
    requested_by text not null
  );
`;

/** Which machines may hold a key: on the roster, or with a claim the owner
 *  has not settled or accepted (it may not be on the roster yet). */
const MAY_HOLD = (device: string) => `(${device} in (select device_id from hub_devices where role = 'machine')
  or ${device} in (select device_id from hub_machine_invites where state in ('pending', 'accepted')))`;

/**
 * Run inside the transaction that changes the roster or a claim: a machine
 * that was on the roster and is not any more, whose claim was refused, or
 * whose claim is gone, loses its key record, its log, its starts and events.
 */
export function machineDiskKeyRosterSql(now: string): string {
  return `
    update hub_machine_disk_key_machines set on_roster_at = ${quote(now)}
      where on_roster_at is null and device_id in (select device_id from hub_devices where role = 'machine');
    delete from hub_machine_disk_key_machines where device_id not in (select device_id from hub_devices where role = 'machine') and (
      on_roster_at is not null or device_id not in (select device_id from hub_machine_invites where state in ('pending', 'accepted')));
    delete from hub_machine_disk_keys where device_id not in (select device_id from hub_machine_disk_key_machines);
    delete from hub_machine_disk_key_releases where device_id not in (select device_id from hub_machine_disk_key_machines);
    delete from hub_machine_starts where device_id not in (select device_id from hub_machine_disk_key_machines);
    delete from hub_machine_key_events where device_id not in (select device_id from hub_machine_disk_key_machines);
    delete from hub_machine_removals where device_id not in (select device_id from hub_devices where role = 'machine');
  `;
}

/** The first record, kept with the claim in its transaction; a machine that
 *  ever had one never gets one again this way. */
export function machineDiskKeyClaimSql(deviceId: string, record: MachineDiskKeyRecord, now: string, when: string): string {
  return `
    insert into hub_machine_disk_key_machines(device_id, created_at) select ${quote(deviceId)}, ${quote(now)} where ${when}
      and not exists (select 1 from hub_machine_removals where device_id = ${quote(deviceId)})
      on conflict(device_id) do nothing;
    insert into hub_machine_disk_keys(device_id, generation, confirm_key, wrapped_key, pending, created_at)
      select ${quote(deviceId)}, ${record.generation}, ${quote(record.confirmKey)}, ${quote(record.wrappedKey)}, 0, ${quote(now)}
      where ${when} and (select count(*) from hub_machine_disk_keys where device_id = ${quote(deviceId)}) = 0
        and exists (select 1 from hub_machine_disk_key_machines where device_id = ${quote(deviceId)});
  `;
}

interface Database {
  init(): Promise<void>;
  query<T>(sql: string): Promise<T[]>;
  execute(sql: string): Promise<void>;
}

export interface StoredDiskKeys {
  current?: MachineDiskKeyRecord;
  next?: MachineDiskKeyRecord;
  lastReleaseAddress?: string;
}

export interface StoredMachineStart {
  requestId: string;
  deviceId: string;
  startHash: string;
  address: string;
  requestedAt: string;
  polledAt: string;
  confirmedAt?: string;
  confirmedBy?: string;
  releasedAt?: string;
}

interface StartRow {
  requestId: string; deviceId: string; startHash: string; address: string; requestedAt: string; polledAt: string;
  confirmedAt: string | null; confirmedBy: string | null; releasedAt: string | null;
}

const START_COLUMNS = `request_id as requestId, device_id as deviceId, start_hash as startHash, address, requested_at as requestedAt,
  polled_at as polledAt, confirmed_at as confirmedAt, confirmed_by as confirmedBy, released_at as releasedAt`;

export class HubMachineDiskKeyStore {
  private ready?: Promise<void>;

  /** `database.init` makes the hub's tables, these and the claims among
   *  them (HubStorage.ensureReady), which the queries here read. */
  constructor(private readonly database: Database) {}

  private async init(): Promise<void> {
    this.ready ??= (async () => {
      await this.database.init();
      await this.database.execute(MACHINE_DISK_KEY_SCHEMA_SQL);
      // Tables made by test servers of builds before read_at.
      const columns = await this.database.query<{ name: string }>("pragma table_info(hub_machine_key_events);");
      if (!columns.some((column) => column.name === "read_at")) await this.database.execute("alter table hub_machine_key_events add column read_at text;");
    })();
    try {
      await this.ready;
    } catch (error) {
      this.ready = undefined;
      throw error;
    }
  }

  async keys(deviceId: string): Promise<StoredDiskKeys> {
    await this.init();
    const rows = await this.database.query<{ generation: number; confirmKey: string; wrappedKey: string; pending: number }>(`
      select generation, confirm_key as confirmKey, wrapped_key as wrappedKey, pending from hub_machine_disk_keys
        where device_id = ${quote(deviceId)} order by generation;`);
    const machine = await this.database.query<{ address: string | null }>(
      `select last_release_address as address from hub_machine_disk_key_machines where device_id = ${quote(deviceId)};`);
    const record = (row: typeof rows[number]): MachineDiskKeyRecord => ({ generation: Number(row.generation), confirmKey: row.confirmKey, wrappedKey: row.wrappedKey });
    const current = rows.find((row) => Number(row.pending) === 0);
    const next = rows.find((row) => Number(row.pending) === 1);
    return {
      ...(current ? { current: record(current) } : {}),
      ...(next ? { next: record(next) } : {}),
      ...(machine[0]?.address ? { lastReleaseAddress: machine[0].address } : {})
    };
  }

  /** Whether the machine may hold a key now: on the roster, or claimed and
   *  not refused. */
  async mayHold(deviceId: string): Promise<boolean> {
    await this.init();
    const rows = await this.database.query<{ held: number }>(`select ${MAY_HOLD(quote(deviceId))} as held;`);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  /** A new pass's record, based on the generation that stands: the one
   *  waiting before it (a lost answer, a second try) is replaced. False when
   *  the record it is based on is not the current one. */
  async putNext(deviceId: string, basedOn: number, next: MachineDiskKeyRecord, now: string): Promise<boolean> {
    await this.init();
    const device = quote(deviceId);
    const rows = await this.database.query<{ held: number }>(`
      begin immediate;
      delete from hub_machine_disk_keys where device_id = ${device} and pending = 1
        and exists (select 1 from hub_machine_disk_keys where device_id = ${device} and pending = 0 and generation = ${basedOn});
      insert into hub_machine_disk_keys(device_id, generation, confirm_key, wrapped_key, pending, created_at)
        select ${device}, ${next.generation}, ${quote(next.confirmKey)}, ${quote(next.wrappedKey)}, 1, ${quote(now)}
        where exists (select 1 from hub_machine_disk_keys where device_id = ${device} and pending = 0 and generation = ${basedOn});
      commit;
      select count(*) as held from hub_machine_disk_keys where device_id = ${device} and pending = 1 and generation = ${next.generation}
        and confirm_key = ${quote(next.confirmKey)} and wrapped_key = ${quote(next.wrappedKey)};
    `);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  /** The machine confirmed the new record: it becomes the current one, and
   *  only then is the one before it forgotten. */
  async promote(deviceId: string, generation: number): Promise<void> {
    await this.init();
    const device = quote(deviceId);
    await this.database.execute(`
      begin immediate;
      delete from hub_machine_disk_keys where device_id = ${device} and pending = 0
        and exists (select 1 from hub_machine_disk_keys where device_id = ${device} and pending = 1 and generation = ${generation});
      update hub_machine_disk_keys set pending = 0 where device_id = ${device} and pending = 1 and generation = ${generation};
      commit;
    `);
  }

  /**
   * A machine on this server's roster moved here from its owner's server
   * before (agreement on disk encryption, §11): its record is kept as it was
   * there, once. True when the record this server keeps is exactly that one
   * (put now, or by the same move before). A move cut short after its record
   * landed here is tried again with the newer record its pass changed to
   * meanwhile on the server it is still on: that one replaces the record
   * here as long as this server never released its key nor saw it start.
   */
  async adoptMoved(deviceId: string, record: MachineDiskKeyRecord, now: string): Promise<boolean> {
    await this.init();
    const device = quote(deviceId);
    const rows = await this.database.query<{ held: number }>(`
      begin immediate;
      insert into hub_machine_disk_key_machines(device_id, created_at, on_roster_at)
        select ${device}, ${quote(now)}, ${quote(now)} where exists (select 1 from hub_devices where device_id = ${device} and role = 'machine')
          and not exists (select 1 from hub_machine_removals where device_id = ${device})
        on conflict(device_id) do nothing;
      delete from hub_machine_disk_keys where device_id = ${device} and pending = 0 and generation < ${record.generation}
        and (select count(*) from hub_machine_disk_keys where device_id = ${device}) = 1
        and not exists (select 1 from hub_machine_disk_key_releases where device_id = ${device})
        and not exists (select 1 from hub_machine_starts where device_id = ${device});
      insert into hub_machine_disk_keys(device_id, generation, confirm_key, wrapped_key, pending, created_at)
        select ${device}, ${record.generation}, ${quote(record.confirmKey)}, ${quote(record.wrappedKey)}, 0, ${quote(now)}
        where exists (select 1 from hub_machine_disk_key_machines where device_id = ${device})
          and (select count(*) from hub_machine_disk_keys where device_id = ${device}) = 0;
      commit;
      select count(*) as held from hub_machine_disk_keys where device_id = ${device} and pending = 0 and generation = ${record.generation}
        and confirm_key = ${quote(record.confirmKey)} and wrapped_key = ${quote(record.wrappedKey)}
        and (select count(*) from hub_machine_disk_keys where device_id = ${device}) = 1;
    `);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  /** The machine moved to another server: this one forgets its record, what
   *  it released, its starts and its events, and never releases its key. */
  async forget(deviceId: string): Promise<void> {
    await this.init();
    const device = quote(deviceId);
    await this.database.execute(`
      begin immediate;
      delete from hub_machine_disk_keys where device_id = ${device};
      delete from hub_machine_disk_key_releases where device_id = ${device};
      delete from hub_machine_starts where device_id = ${device};
      delete from hub_machine_key_events where device_id = ${device};
      delete from hub_machine_disk_key_machines where device_id = ${device};
      commit;
    `);
  }

  async start(deviceId: string): Promise<StoredMachineStart | undefined> {
    await this.init();
    const rows = await this.database.query<StartRow>(`select ${START_COLUMNS} from hub_machine_starts where device_id = ${quote(deviceId)};`);
    return rows[0] ? start(rows[0]) : undefined;
  }

  async startById(requestId: string): Promise<StoredMachineStart | undefined> {
    await this.init();
    const rows = await this.database.query<StartRow>(`select ${START_COLUMNS} from hub_machine_starts where request_id = ${quote(requestId)};`);
    return rows[0] ? start(rows[0]) : undefined;
  }

  /** A new start for the machine, in place of the one it had. */
  async openStart(requestId: string, deviceId: string, startHash: string, address: string, now: string): Promise<void> {
    await this.init();
    await this.database.execute(`
      begin immediate;
      delete from hub_machine_starts where device_id = ${quote(deviceId)};
      insert into hub_machine_starts(request_id, device_id, start_hash, address, requested_at, polled_at)
        values (${quote(requestId)}, ${quote(deviceId)}, ${quote(startHash)}, ${quote(address)}, ${quote(now)}, ${quote(now)});
      commit;
    `);
  }

  async polled(requestId: string, now: string): Promise<void> {
    await this.init();
    await this.database.execute(`update hub_machine_starts set polled_at = ${quote(now)} where request_id = ${quote(requestId)};`);
  }

  /** The owner's yes; the first one counts. True when the start stands
   *  confirmed (by this answer or an earlier one). */
  async confirm(requestId: string, startHash: string, by: string, now: string): Promise<boolean> {
    await this.init();
    // A yes that lapsed unused can be given again.
    const fresh = quote(new Date(Date.parse(now) - MACHINE_START_CONFIRMATION_MS).toISOString());
    const rows = await this.database.query<{ held: number }>(`
      update hub_machine_starts set confirmed_at = ${quote(now)}, confirmed_by = ${quote(by)}
        where request_id = ${quote(requestId)} and start_hash = ${quote(startHash)} and (confirmed_at is null or confirmed_at <= ${fresh})
          and released_at is null;
      select count(*) as held from hub_machine_starts where request_id = ${quote(requestId)} and start_hash = ${quote(startHash)}
        and confirmed_at > ${fresh} and released_at is null;
    `);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  /**
   * Releases the wrapped key of one generation to a confirmed start, in one
   * transaction that checks again that the machine may hold a key, that the
   * generation stands, and that the yes is fresh and unspent, and spends it.
   */
  async release(requestId: string, deviceId: string, startHash: string, generation: number, address: string, now: string): Promise<string | undefined> {
    await this.init();
    const device = quote(deviceId);
    const at = quote(now);
    const fresh = quote(new Date(Date.parse(now) - MACHINE_START_CONFIRMATION_MS).toISOString());
    const rows = await this.database.query<{ wrappedKey: string }>(`
      begin immediate;
      update hub_machine_starts set released_at = ${at}
        where request_id = ${quote(requestId)} and device_id = ${device} and start_hash = ${quote(startHash)} and released_at is null
          and confirmed_at is not null and confirmed_at > ${fresh}
          and ${MAY_HOLD(device)}
          and exists (select 1 from hub_machine_disk_keys where device_id = ${device} and generation = ${generation});
      insert into hub_machine_disk_key_releases(device_id, generation, at, address) select ${device}, ${generation}, ${at}, ${quote(address)} where changes() = 1;
      update hub_machine_disk_key_machines set last_release_address = ${quote(address)}
        where device_id = ${device} and exists (select 1 from hub_machine_starts where request_id = ${quote(requestId)} and released_at = ${at});
      commit;
      select wrapped_key as wrappedKey from hub_machine_disk_keys where device_id = ${device} and generation = ${generation}
        and exists (select 1 from hub_machine_starts where request_id = ${quote(requestId)} and released_at = ${at});
    `);
    return rows[0]?.wrappedKey;
  }

  /** The starts polled since `since`, for the owner's devices. */
  async openStarts(since: string): Promise<StoredMachineStart[]> {
    await this.init();
    const rows = await this.database.query<StartRow>(`
      select ${START_COLUMNS} from hub_machine_starts where released_at is null and polled_at >= ${quote(since)} order by requested_at limit 100;`);
    return rows.map(start);
  }

  /** A copy tried to start while the machine ran: one event per start. True
   *  when it is new. */
  async addEvent(eventId: string, deviceId: string, kind: "copy-while-running", startHash: string, address: string, now: string): Promise<boolean> {
    await this.init();
    const rows = await this.database.query<{ added: number }>(`
      delete from hub_machine_key_events where at < ${quote(new Date(Date.parse(now) - MACHINE_KEY_EVENT_KEPT_MS).toISOString())};
      insert into hub_machine_key_events(event_id, device_id, kind, start_hash, at, address)
        values (${quote(eventId)}, ${quote(deviceId)}, ${quote(kind)}, ${quote(startHash)}, ${quote(now)}, ${quote(address)})
        on conflict(device_id, kind, start_hash) do nothing;
      select count(*) as added from hub_machine_key_events where event_id = ${quote(eventId)};
    `);
    return Number(rows[0]?.added ?? 0) === 1;
  }

  async events(since: string): Promise<Array<{ eventId: string; deviceId: string; kind: "copy-while-running"; at: string; address: string }>> {
    await this.init();
    return this.database.query(`select event_id as eventId, device_id as deviceId, kind, at, address from hub_machine_key_events
      where at >= ${quote(since)} and read_at is null order by at desc limit 100;`);
  }

  async releases(deviceId: string): Promise<Array<{ generation: number; at: string; address: string }>> {
    await this.init();
    return this.database.query(`select generation, at, address from hub_machine_disk_key_releases where device_id = ${quote(deviceId)} order by seq;`);
  }

  /** What a machine that is not on the roster yet called itself in its claim. */
  async claimedName(deviceId: string): Promise<string | undefined> {
    await this.init();
    const rows = await this.database.query<{ name: string | null }>(`
      select json_extract(claim_json, '$.name') as name from hub_machine_invites where device_id = ${quote(deviceId)} order by claimed_at desc limit 1;`);
    return typeof rows[0]?.name === "string" && rows[0].name ? rows[0].name : undefined;
  }

  /** A copy's event the owner read: gone for all her devices, and that copy's
   *  start stays known, so its next try adds no event. */
  async dismissEvent(eventId: string, now: string): Promise<void> {
    await this.init();
    await this.database.execute(`update hub_machine_key_events set read_at = ${quote(now)} where event_id = ${quote(eventId)} and read_at is null;`);
  }

  /**
   * The owner removed the machine where she answers its start (a phone
   * without her computer): in one transaction its key, what was released,
   * its starts and events go, as when it leaves the roster, and the removal
   * is kept for her computer to finish. False for a device that is no
   * machine of hers.
   */
  async remove(deviceId: string, by: string, now: string): Promise<boolean> {
    await this.init();
    const device = quote(deviceId);
    const rows = await this.database.query<{ held: number }>(`
      begin immediate;
      insert into hub_machine_removals(device_id, requested_at, requested_by) select ${device}, ${quote(now)}, ${quote(by)}
        where ${MAY_HOLD(device)} on conflict(device_id) do nothing;
      delete from hub_machine_disk_keys where device_id in (select device_id from hub_machine_removals where device_id = ${device});
      delete from hub_machine_disk_key_releases where device_id in (select device_id from hub_machine_removals where device_id = ${device});
      delete from hub_machine_starts where device_id in (select device_id from hub_machine_removals where device_id = ${device});
      delete from hub_machine_key_events where device_id in (select device_id from hub_machine_removals where device_id = ${device});
      delete from hub_machine_disk_key_machines where device_id in (select device_id from hub_machine_removals where device_id = ${device});
      commit;
      select count(*) as held from hub_machine_removals where device_id = ${device};
    `);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  async removed(deviceId: string): Promise<boolean> {
    await this.init();
    const rows = await this.database.query<{ held: number }>(`select count(*) as held from hub_machine_removals where device_id = ${quote(deviceId)};`);
    return Number(rows[0]?.held ?? 0) === 1;
  }

  async removals(): Promise<Array<{ deviceId: string; requestedAt: string }>> {
    await this.init();
    return this.database.query(`select device_id as deviceId, requested_at as requestedAt from hub_machine_removals order by requested_at;`);
  }

  /** After the server was restored from a snapshot: no start or yes made
   *  before it counts. */
  async clearStarts(): Promise<void> {
    await this.init();
    await this.database.execute("delete from hub_machine_starts;");
  }
}

function start(row: StartRow): StoredMachineStart {
  return {
    requestId: row.requestId, deviceId: row.deviceId, startHash: row.startHash, address: row.address, requestedAt: row.requestedAt, polledAt: row.polledAt,
    ...(row.confirmedAt ? { confirmedAt: row.confirmedAt } : {}),
    ...(row.confirmedBy ? { confirmedBy: row.confirmedBy } : {}),
    ...(row.releasedAt ? { releasedAt: row.releasedAt } : {})
  };
}

function quote(value: string): string {
  // The sqlite3 shell reads statements line by line and a NUL ends a line.
  if (value.includes("\u0000")) throw new Error("A value with a NUL character cannot be stored.");
  return `'${value.replace(/'/g, "''")}'`;
}
