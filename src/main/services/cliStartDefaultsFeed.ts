import type { CliStartDefaultsByKind } from "../../shared/cliStartDefaults";

/**
 * A machine's CLIs' start defaults for its hello (src/shared/cliStartDefaults.ts):
 * what was last read is said at once (reading takes the CLIs a few seconds),
 * read again in the background once it is older than `freshMs`, and a read
 * that changes what the last hello said asks for another hello.
 */
export class CliStartDefaultsFeed {
  private value?: CliStartDefaultsByKind;
  /** When the last read ended (none yet: never read). */
  private readAt?: number;
  private reading?: Promise<void>;
  private said?: string;
  /** Asks for another hello, as the last one said. */
  private changed?: () => void;
  private failed?: (error: unknown) => void;
  /** Counts the changes of accounts: a read that began before one is old. */
  private accountChanges = 0;

  constructor(
    private readonly read: () => Promise<CliStartDefaultsByKind | undefined>,
    private readonly freshMs = 5 * 60_000,
    private readonly now: () => number = Date.now
  ) {}

  /** What a hello says now; `changed` is called once a background read
   *  changes it (for another hello), `failed` when a read fails. */
  take(changed: () => void, failed?: (error: unknown) => void): CliStartDefaultsByKind | undefined {
    this.changed = changed;
    this.failed = failed;
    this.refresh();
    this.said = JSON.stringify(this.value ?? null);
    return this.value;
  }

  /** A CLI is on another account, which may start in another model: read
   *  again now, not when what was read has grown old. */
  accountChanged(): void {
    this.accountChanges += 1;
    this.readAt = undefined;
    if (this.changed) this.refresh();
  }

  /** The read in progress, if any (tests). */
  settled(): Promise<void> {
    return this.reading ?? Promise.resolve();
  }

  private refresh(): void {
    const { accountChanges } = this;
    if (this.reading || (this.readAt !== undefined && this.now() - this.readAt < this.freshMs)) return;
    this.reading = this.read()
      .then((value) => {
        this.value = value;
        this.readAt = this.now();
        if (JSON.stringify(value ?? null) !== this.said) this.changed?.();
      }, (error: unknown) => {
        this.readAt = this.now();
        this.failed?.(error);
      })
      .finally(() => {
        this.reading = undefined;
        if (accountChanges !== this.accountChanges) { this.readAt = undefined; this.refresh(); }
      });
  }
}
