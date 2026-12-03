/*
 * One list made of two (the iPhone app: the phone's own titles and the online catalog's), read a page at a time.
 * "mix" takes one from each in turn, then the rest of the longer one; "first" shows the phone's list before the
 * catalog's (for orders that can't be merged without having both lists whole, like A to Z). Every place of the long
 * list belongs to exactly one title, so turning pages never skips or repeats one.
 */
export type Slot = { from: 'mine' | 'cloud'; i: number }

export function slotAt(p: number, mine: number, cloud: number, how: 'mix' | 'first'): Slot | null {
  if (p < 0 || p >= mine + cloud) return null
  if (how === 'first') return p < mine ? { from: 'mine', i: p } : { from: 'cloud', i: p - mine }
  const both = 2 * Math.min(mine, cloud)
  if (p < both) return p % 2 === 0 ? { from: 'mine', i: p / 2 } : { from: 'cloud', i: (p - 1) / 2 }
  return mine > cloud ? { from: 'mine', i: p - cloud } : { from: 'cloud', i: p - mine }
}

/** The titles of one page, in order, and which part of the catalog's list they need (from, to: not included). */
export function pageSlots(
  offset: number,
  limit: number,
  mine: number,
  cloud: number,
  how: 'mix' | 'first'
): { slots: Slot[]; cloudFrom: number; cloudTo: number } {
  const slots: Slot[] = []
  for (let p = offset; p < offset + limit; p++) {
    const s = slotAt(p, mine, cloud, how)
    if (!s) break
    slots.push(s)
  }
  const c = slots.filter((s) => s.from === 'cloud').map((s) => s.i)
  return c.length
    ? { slots, cloudFrom: Math.min(...c), cloudTo: Math.max(...c) + 1 }
    : { slots, cloudFrom: 0, cloudTo: 0 }
}
