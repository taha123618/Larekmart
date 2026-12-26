import type { RedisClient } from "./types.js";

// ─── Redis HyperLogLog Helpers (PFADD / PFCOUNT / PFMERGE) ────────────────────

/**
 * Adds one or more unique elements to a Redis HyperLogLog key (~12 KB fixed, ~0.81% std error).
 * Returns `true` if the HyperLogLog cardinality estimate changed, `false` otherwise.
 */
export async function hllAdd(
  client: RedisClient,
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
  client: RedisClient,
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
  client: RedisClient,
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

// ─── In-Memory Cuckoo Filter (2-Choice Fingerprint Buckets with Delete) ───────

export interface CuckooFilterOptions {
  /** Expected number of distinct items (default: 100_000). */
  expectedItems?: number;
  /** Number of fingerprint slots per bucket (default: 4). */
  bucketSize?: number;
  /** Bits per fingerprint, between 4 and 16 (default: 12). */
  fingerprintBits?: number;
  /** Maximum relocation kicks before reporting capacity full (default: 500). */
  maxKicks?: number;
}

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function hashFingerprint32(fp: number): number {
  let h = fp >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Space-efficient probabilistic set supporting fast lookups AND element deletion
 * via 2-choice cuckoo hashing with compact fingerprints.
 */
export class CuckooFilter {
  public readonly bucketCount: number;
  public readonly bucketSize: number;
  public readonly fingerprintBits: number;
  public readonly maxKicks: number;
  private readonly fingerprintMask: number;
  private readonly buckets: Uint16Array;
  private _size = 0;

  constructor(options: CuckooFilterOptions = {}) {
    const n = Math.max(1, Math.floor(options.expectedItems ?? 100_000));
    this.bucketSize = Math.max(
      1,
      Math.min(16, Math.floor(options.bucketSize ?? 4)),
    );
    this.fingerprintBits = Math.max(
      4,
      Math.min(16, Math.floor(options.fingerprintBits ?? 12)),
    );
    this.maxKicks = Math.max(1, Math.floor(options.maxKicks ?? 500));
    this.fingerprintMask = (1 << this.fingerprintBits) - 1;

    // Size buckets to next power of 2 at <=85% target load factor for reliable inserts
    const minBuckets = Math.ceil(n / (this.bucketSize * 0.85));
    this.bucketCount = Math.max(2, nextPowerOfTwo(minBuckets));
    this.buckets = new Uint16Array(this.bucketCount * this.bucketSize);
  }

  private fingerprint(value: string): number {
    const fp = murmurMix32(value) & this.fingerprintMask;
    return fp === 0 ? 1 : fp;
  }

  private indexHash(value: string): number {
    return (fnv1a32(value) & (this.bucketCount - 1)) >>> 0;
  }

  private altIndex(index: number, fp: number): number {
    const offset = (hashFingerprint32(fp) | 1) & (this.bucketCount - 1);
    return (index ^ offset) >>> 0;
  }

  private insertIntoBucket(bucketIdx: number, fp: number): boolean {
    const base = bucketIdx * this.bucketSize;
    for (let slot = 0; slot < this.bucketSize; slot++) {
      if (this.buckets[base + slot] === 0) {
        this.buckets[base + slot] = fp;
        return true;
      }
    }
    return false;
  }

  private bucketContains(bucketIdx: number, fp: number): boolean {
    const base = bucketIdx * this.bucketSize;
    for (let slot = 0; slot < this.bucketSize; slot++) {
      if (this.buckets[base + slot] === fp) {
        return true;
      }
    }
    return false;
  }

  private removeFromBucket(bucketIdx: number, fp: number): boolean {
    const base = bucketIdx * this.bucketSize;
    for (let slot = 0; slot < this.bucketSize; slot++) {
      if (this.buckets[base + slot] === fp) {
        this.buckets[base + slot] = 0;
        return true;
      }
    }
    return false;
  }

  /**
   * Inserts an item into the filter. Returns `false` if the filter is full
   * (exceeded `maxKicks` relocations).
   */
  public add(value: string): boolean {
    let fp = this.fingerprint(value);
    const i1 = this.indexHash(value);
    const i2 = this.altIndex(i1, fp);

    if (this.insertIntoBucket(i1, fp) || this.insertIntoBucket(i2, fp)) {
      this._size++;
      return true;
    }

    let idx = Math.random() < 0.5 ? i1 : i2;
    for (let kick = 0; kick < this.maxKicks; kick++) {
      const slot = Math.floor(Math.random() * this.bucketSize);
      const pos = idx * this.bucketSize + slot;
      const evicted = this.buckets[pos]!;
      this.buckets[pos] = fp;
      fp = evicted;

      idx = this.altIndex(idx, fp);
      if (this.insertIntoBucket(idx, fp)) {
        this._size++;
        return true;
      }
    }

    return false;
  }

  public mightContain(value: string): boolean {
    const fp = this.fingerprint(value);
    const i1 = this.indexHash(value);
    if (this.bucketContains(i1, fp)) return true;
    const i2 = this.altIndex(i1, fp);
    return this.bucketContains(i2, fp);
  }

  /**
   * Removes one occurrence of an item from the filter. Returns `true` if a
   * matching fingerprint was found and removed, `false` otherwise.
   */
  public delete(value: string): boolean {
    const fp = this.fingerprint(value);
    const i1 = this.indexHash(value);
    if (this.removeFromBucket(i1, fp)) {
      this._size--;
      return true;
    }
    const i2 = this.altIndex(i1, fp);
    if (this.removeFromBucket(i2, fp)) {
      this._size--;
      return true;
    }
    return false;
  }

  public clear(): void {
    this.buckets.fill(0);
    this._size = 0;
  }

  public get size(): number {
    return this._size;
  }

  public get capacity(): number {
    return this.bucketCount * this.bucketSize;
  }

  public get loadFactor(): number {
    return this._size / this.capacity;
  }

  public get byteSize(): number {
    return this.buckets.byteLength;
  }
}
