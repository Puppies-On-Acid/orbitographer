export interface NavigationTicket<T> {
  revision: number;
  result: Promise<T>;
}

/** Gate navigation commits by intent, and share an existing read when the
 * same pending address is chosen again. Cancellation forgets an obsolete read
 * even when its IPC transport cannot be cancelled. */
export class SystemNavigation<T> {
  private sequence = 0;
  private pending: NavigationTicket<T> & { address: string } | null = null;

  get revision(): number { return this.sequence; }
  get busy(): boolean { return this.pending !== null; }
  isCurrent(revision: number): boolean { return this.sequence === revision; }

  invalidate(): void {
    this.sequence++;
    this.pending = null;
  }

  request(address: string, load: () => T | Promise<T>): NavigationTicket<T> {
    const revision = ++this.sequence;
    const result = this.pending?.address === address ? this.pending.result : Promise.resolve().then(load);
    this.pending = { revision, result, address };
    return { revision, result };
  }

  settle(revision: number): void {
    if (this.pending?.revision === revision) this.pending = null;
  }
}
