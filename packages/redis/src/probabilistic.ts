import type { Redis } from "ioredis";

// ─── Redis HyperLogLog Helpers (PFADD / PFCOUNT / PFMERGE) ────────────────────

/**
 * Adds one or more unique elements to a Redis HyperLogLog key (~12 KB fixed, ~0.81% std error).
 * Returns `true` if the HyperLogLog cardinality estimate changed, `false` otherwise.
 */
export async function hllAdd(
  client: Redis,
  key: string,
  elements: string | string[],
  ttlSeconds?: number,
): Promise<boolean> {
  const items = Array.isArray(elements) ? elements : [elements];
  if (items.length === 0) return false;
  try {
    const changed = await client.pfadd(key, ...items);
    if (ttlSeconds && ttlSeconds > 0) {
      await client.expire(key, ttlSeconds);
    }
    return changed === 1;
  } catch {
    return false;
  }
}

/**
 * Returns the approximate unique cardinality across one or more Redis HyperLogLog keys.
 */
export async function hllCount(
  client: Redis,
  ...keys: string[]
): Promise<number> {
  if (keys.length === 0) return 0;
  try {
    return await client.pfcount(...keys);
  } catch {
    return 0;
  }
}

/**
 * Merges multiple Redis HyperLogLog keys into `destKey` (e.g. daily keys into a weekly rollup).
 */
export async function hllMerge(
  client: Redis,
  destKey: string,
  ...sourceKeys: string[]
): Promise<boolean> {
  if (sourceKeys.length === 0) return false;
  try {
    await client.pfmerge(destKey, ...sourceKeys);
    return true;
  } catch {
    return false;
  }
}

// ─── In-Memory Bloom Filter (Double-Hashing FNV-1a + Mix) ─────────────────────

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function murmurMix32(input: string): number {
  let h = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
  }
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export interface BloomFilterOptions {
  /** Expected number of distinct items (default: 100_000). */
  expectedItems?: number;
  /** Target false positive rate between 0 and 1 (default: 0.01 = 1%). */
  falsePositiveRate?: number;
}

/**
 * Compact probabilistic set for fast negative-lookup protection (zero false negatives).
 * Note: Standard Bloom filters do not support element deletion; rebuild on large deletes.
 */
export class BloomFilter {
  public readonly bitCount: number;
  public readonly hashCount: number;
  private readonly bits: Uint8Array;

  constructor(options: BloomFilterOptions = {}) {
    const n = Math.max(1, Math.floor(options.expectedItems ?? 100_000));
    const p = Math.min(0.5, Math.max(1e-6, options.falsePositiveRate ?? 0.01));

    const m = Math.ceil((-n * Math.log(p)) / (Math.LN2 * Math.LN2));
    const k = Math.max(1, Math.round((m / n) * Math.LN2));

    this.bitCount = Math.max(64, m);
    this.hashCount = k;
    this.bits = new Uint8Array(Math.ceil(this.bitCount / 8));
  }

  private getBitPositions(value: string): number[] {
    const h1 = fnv1a32(value);
    const h2 = murmurMix32(value) || 1;
    const positions: number[] = new Array<number>(this.hashCount);
    for (let i = 0; i < this.hashCount; i++) {
      positions[i] = ((h1 + Math.imul(i, h2)) >>> 0) % this.bitCount;
    }
    return positions;
  }

  public add(value: string): void {
    for (const bit of this.getBitPositions(value)) {
      const byteIdx = bit >>> 3;
      const mask = 1 << (bit & 7);
      this.bits[byteIdx] = (this.bits[byteIdx] ?? 0) | mask;
    }
  }

  public mightContain(value: string): boolean {
    for (const bit of this.getBitPositions(value)) {
      const byteIdx = bit >>> 3;
      const mask = 1 << (bit & 7);
      if (((this.bits[byteIdx] ?? 0) & mask) === 0) {
        return false;
      }
    }
    return true;
  }

  public clear(): void {
    this.bits.fill(0);
  }

  public get byteSize(): number {
    return this.bits.byteLength;
  }

  public toBase64(): string {
    return Buffer.from(this.bits).toString("base64");
  }

  public static fromBase64(
    encoded: string,
    bitCount: number,
    hashCount: number,
  ): BloomFilter {
    const filter = Object.create(BloomFilter.prototype) as BloomFilter;
    const buf = Buffer.from(encoded, "base64");
    Object.assign(filter, {
      bitCount,
      hashCount,
      bits: new Uint8Array(buf),
    });
    return filter;
  }
}

// ─── Count-Min Sketch (Approximate Frequency & Heavy Hitters) ────────────────

export interface CountMinSketchOptions {
  /** Additive error bound factor epsilon (default: 0.001 -> width ~2719). */
  epsilon?: number;
  /** Failure probability delta (default: 0.01 -> depth 5). */
  delta?: number;
}

/**
 * Sub-linear frequency estimator that never underestimates true item counts.
 */
export class CountMinSketch {
  public readonly width: number;
  public readonly depth: number;
  private readonly table: Uint32Array;

  constructor(options: CountMinSketchOptions = {}) {
    const epsilon = Math.min(0.1, Math.max(1e-5, options.epsilon ?? 0.001));
    const delta = Math.min(0.5, Math.max(1e-5, options.delta ?? 0.01));

    this.width = Math.max(16, Math.ceil(Math.E / epsilon));
    this.depth = Math.max(1, Math.ceil(Math.log(1 / delta)));
    this.table = new Uint32Array(this.width * this.depth);
  }

  private colIndex(item: string, row: number): number {
    const h1 = fnv1a32(item);
    const h2 = murmurMix32(item) || 1;
    return ((h1 + Math.imul(row + 1, h2)) >>> 0) % this.width;
  }

  public increment(item: string, count: number = 1): void {
    if (count <= 0) return;
    const delta = Math.floor(count);
    for (let row = 0; row < this.depth; row++) {
      const idx = row * this.width + this.colIndex(item, row);
      this.table[idx] = (this.table[idx] ?? 0) + delta;
    }
  }

  public estimate(item: string): number {
    let min = Infinity;
    for (let row = 0; row < this.depth; row++) {
      const idx = row * this.width + this.colIndex(item, row);
      const val = this.table[idx] ?? 0;
      if (val < min) min = val;
    }
    return min === Infinity ? 0 : min;
  }

  public reset(): void {
    this.table.fill(0);
  }

  public get byteSize(): number {
    return this.table.byteLength;
  }
}
