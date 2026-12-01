/*
 * Long work over a few hundred thousand titles, written as generators that pause now and then. runSliced does a little
 * at a time, so the app keeps answering in between; runSync does it all in one go.
 */

/** How many titles to go through between pauses. */
export const SLICE_EVERY = 2000

export function runSync<T>(gen: Generator<void, T, void>): T {
  for (;;) {
    const r = gen.next()
    if (r.done) return r.value
  }
}

export async function runSliced<T>(gen: Generator<void, T, void>): Promise<T> {
  let start = Date.now()
  for (;;) {
    const r = gen.next()
    if (r.done) return r.value
    if (Date.now() - start > 12) {
      await new Promise((res) => setImmediate(res))
      start = Date.now()
    }
  }
}

/** A sorted copy, in the same order as [...list].sort(compare) (equal ones keep their places), with pauses. */
export function* sortWork<T>(
  list: readonly T[],
  compare: (a: T, b: T) => number
): Generator<void, T[], void> {
  let from: T[] = []
  for (let i = 0; i < list.length; i += SLICE_EVERY) {
    for (const x of list.slice(i, i + SLICE_EVERY).sort(compare)) from.push(x)
    yield
  }
  let n = 0
  for (let size = SLICE_EVERY; size < list.length; size *= 2) {
    const to: T[] = []
    for (let lo = 0; lo < from.length; lo += size * 2) {
      const mid = Math.min(lo + size, from.length)
      const hi = Math.min(mid + size, from.length)
      let a = lo
      let b = mid
      while (a < mid || b < hi) {
        if (++n % SLICE_EVERY === 0) yield
        to.push(b >= hi || (a < mid && compare(from[a], from[b]) <= 0) ? from[a++] : from[b++])
      }
    }
    from = to
  }
  return from
}
