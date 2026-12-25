/** Lightweight binary min-heaps with Python heapq-compatible tie-breaking. */

/**
 * Generic binary min-heap matching Python heapq semantics.
 */
export class MinHeap<T> {
  private readonly items: T[] = [];
  private readonly compare: (a: T, b: T) => number;

  constructor(compare: (a: T, b: T) => number) {
    this.compare = compare;
  }

  get size(): number {
    return this.items.length;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    const arr = this.items;
    arr.push(item);
    this.siftUp(arr.length - 1);
  }

  pop(): T | undefined {
    const arr = this.items;
    const len = arr.length;
    if (len === 0) return undefined;
    const top = arr[0];
    const last = arr.pop()!;
    if (len > 1) {
      arr[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  /**
   * Equivalent to Python heapq.heapreplace(heap, item).
   * Pops and returns the smallest item and pushes the new item in one siftDown.
   */
  replace(item: T): T {
    const arr = this.items;
    const top = arr[0];
    arr[0] = item;
    this.siftDown(0);
    return top;
  }

  toArray(): T[] {
    return this.items.slice();
  }

  private siftUp(idx: number): void {
    const arr = this.items;
    const cmp = this.compare;
    const item = arr[idx];
    while (idx > 0) {
      const parent = (idx - 1) >>> 1;
      const pItem = arr[parent];
      if (cmp(item, pItem) >= 0) break;
      arr[idx] = pItem;
      idx = parent;
    }
    arr[idx] = item;
  }

  private siftDown(idx: number): void {
    const arr = this.items;
    const cmp = this.compare;
    const len = arr.length;
    const item = arr[idx];
    const half = len >>> 1;
    while (idx < half) {
      let child = (idx << 1) + 1;
      const right = child + 1;
      if (right < len && cmp(arr[right], arr[child]) < 0) {
        child = right;
      }
      if (cmp(item, arr[child]) <= 0) break;
      arr[idx] = arr[child];
      idx = child;
    }
    arr[idx] = item;
  }
}

/**
 * Allocation-free parallel-array min-heap for numeric triplets (key, a, b).
 * Lexicographical order: smaller key first, then smaller a, then smaller b
 * (identical to Python heapq on tuples (-score, i, j)).
 */
export class TripletMinHeap {
  private keys: number[] = [];
  private as: number[] = [];
  private bs: number[] = [];
  private len = 0;

  /** Popped output slots (read immediately after pop()) */
  outKey = 0;
  outA = 0;
  outB = 0;

  get size(): number {
    return this.len;
  }

  peekKey(): number {
    return this.keys[0];
  }

  push(key: number, a: number, b: number): void {
    let idx = this.len++;
    const keys = this.keys;
    const as = this.as;
    const bs = this.bs;

    while (idx > 0) {
      const parent = (idx - 1) >>> 1;
      const pk = keys[parent];
      const pa = as[parent];
      const pb = bs[parent];
      if (key > pk || (key === pk && (a > pa || (a === pa && b >= pb)))) {
        break;
      }
      keys[idx] = pk;
      as[idx] = pa;
      bs[idx] = pb;
      idx = parent;
    }
    keys[idx] = key;
    as[idx] = a;
    bs[idx] = b;
  }

  pop(): boolean {
    if (this.len === 0) return false;
    const keys = this.keys;
    const as = this.as;
    const bs = this.bs;

    this.outKey = keys[0];
    this.outA = as[0];
    this.outB = bs[0];

    const lastIdx = --this.len;
    if (lastIdx === 0) return true;

    const k = keys[lastIdx];
    const a = as[lastIdx];
    const b = bs[lastIdx];
    let idx = 0;
    const half = lastIdx >>> 1;

    while (idx < half) {
      let child = (idx << 1) + 1;
      const right = child + 1;
      if (right < lastIdx) {
        const lk = keys[child];
        const rk = keys[right];
        if (
          rk < lk ||
          (rk === lk && (as[right] < as[child] || (as[right] === as[child] && bs[right] < bs[child])))
        ) {
          child = right;
        }
      }
      const ck = keys[child];
      const ca = as[child];
      const cb = bs[child];
      if (k < ck || (k === ck && (a < ca || (a === ca && b <= cb)))) {
        break;
      }
      keys[idx] = ck;
      as[idx] = ca;
      bs[idx] = cb;
      idx = child;
    }
    keys[idx] = k;
    as[idx] = a;
    bs[idx] = b;
    return true;
  }
}
