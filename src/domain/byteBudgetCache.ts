/**
 * A least-recently-used cache bounded by a BYTE budget instead of an entry
 * count (v0.5.6 terrestrial bake cache, ADR-0037 bounded resources).
 *
 * - `get` refreshes recency; `set` inserts or replaces, then evicts the least
 *   recently used entries until the total fits the budget.
 * - An entry larger than the whole budget is never stored (and evicts nothing).
 * - `trim(bytes)` evicts down to a smaller target (0 empties the cache), e.g.
 *   when the user switches to a mode that needs no cached bakes.
 * - `clear()` also starts a new GENERATION: work requested before it (e.g.
 *   an in-flight worker bake) must store its result with `setIfCurrent`,
 *   which refuses stale generations, so a cleared cache is never refilled
 *   by results nobody asked for afterwards. Requests made after the clear
 *   take the new generation and cache normally.
 * Sizes are supplied by the caller (`sizeOf`) and must be non-negative.
 */
export class ByteBudgetLru<K, V> {
  private readonly entries = new Map<K, { value: V; bytes: number }>();
  private total = 0;
  private currentGeneration = 0;
  readonly budgetBytes: number;
  private readonly sizeOf: (value: V) => number;
  constructor(budgetBytes: number, sizeOf: (value: V) => number) {
    if (!(budgetBytes >= 0)) throw new RangeError('Byte budget must be non-negative');
    this.budgetBytes = budgetBytes;
    this.sizeOf = sizeOf;
  }
  get size(): number { return this.entries.size; }
  get bytes(): number { return this.total; }
  /** Token for work started now; compare with `setIfCurrent`. */
  get generation(): number { return this.currentGeneration; }
  has(key: K): boolean { return this.entries.has(key); }
  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key); this.entries.set(key, entry);
    return entry.value;
  }
  set(key: K, value: V): boolean {
    const bytes = this.sizeOf(value);
    if (!(bytes >= 0)) throw new RangeError('Entry size must be non-negative');
    this.delete(key);
    if (bytes > this.budgetBytes) return false;
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    this.trim(this.budgetBytes);
    return true;
  }
  /** `set` only if no `clear()` happened since `generation` was read. */
  setIfCurrent(generation: number, key: K, value: V): boolean {
    return generation === this.currentGeneration ? this.set(key, value) : false;
  }
  delete(key: K): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    this.total -= entry.bytes;
    return true;
  }
  /** Evict least-recently-used entries until at most `bytes` remain. */
  trim(bytes: number): void {
    for (const key of this.entries.keys()) {
      if (this.total <= bytes) break;
      this.delete(key);
    }
  }
  clear(): void { this.trim(0); this.currentGeneration++; }
}
