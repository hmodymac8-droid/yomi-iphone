/*
 * How a list of titles is sorted. Several can be picked, the most important first: "sites+chapters" puts the titles on
 * most sites first, and those on as many sites by how many chapters they have. A to Z (or Z to A) leaves nothing to
 * decide, so it always comes last.
 */

export type SortBy = 'chapters' | 'sites' | 'genre'
export type SortEnd = 'site' | 'az' | 'za'
export interface SortOrder {
  by: SortBy[]
  end: SortEnd
}

const BY: readonly string[] = ['chapters', 'sites', 'genre']

/** Reads a saved or asked-for order. Anything unknown is left out; nothing left is the usual order ("site"). */
export function parseSort(text: unknown): SortOrder {
  const by: SortBy[] = []
  for (const part of typeof text === 'string' ? text.split('+') : []) {
    if (part === 'az' || part === 'za') return { by, end: part }
    if (BY.includes(part) && !by.includes(part as SortBy)) by.push(part as SortBy)
  }
  return { by, end: 'site' }
}

export function sortText({ by, end }: SortOrder): string {
  return [...by, ...(end === 'site' && by.length > 0 ? [] : [end])].join('+')
}

/** The order after choosing `value` in place `at` (0 = the first). Choosing '' or "site" drops what comes after too. */
export function chooseSort(text: string, at: number, value: string): string {
  const parts = sortText(parseSort(text)).split('+')
  const next = value && value !== 'site' ? [value, ...parts.slice(at + 1)] : []
  return sortText(parseSort([...parts.slice(0, at), ...next].join('+')))
}
