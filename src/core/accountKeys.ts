/*
 * Turning an account's name and password into what is sent (supabase/migrations/…_web_accounts.sql). Any name and any
 * password will do. The password itself is never sent: a long key is worked out from it first, slowly on purpose.
 *
 * These results must never change, in any app that signs in (tests/accountKeys.test.ts holds examples): with a
 * different result, nobody could get into their account.
 */

/** How many rounds the password key takes (about half a second on a phone). Part of the result: never change it. */
const ROUNDS = 310_000

export const MAX_NAME = 200
export const MAX_PASSWORD = 5000

/** A name's one standard spelling: "  Ahmed " and "ahmed" are the same account. Empty when there is nothing in it. */
export function standardName(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

/** The name as it is shown and stored (no character the database can't keep). */
export function shownName(name: string): string {
  return [...name.replace(/\s+/gu, ' ').trim()]
    .filter((c) => c !== '\0')
    .map((c) => (/^[\ud800-\udfff]$/.test(c) ? '�' : c))
    .slice(0, MAX_NAME)
    .join('')
}

const hex = (b: ArrayBuffer): string =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const bytes = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s)

/** What an account is found by. */
export async function nameKey(name: string): Promise<string> {
  return hex(
    await globalThis.crypto.subtle.digest('SHA-256', bytes('yomi-name-1|' + standardName(name)))
  )
}

/** What is sent in place of the password. The name is part of it: the same password gives each account another key. */
export async function passwordKey(name: string, password: string): Promise<string> {
  const salt = await globalThis.crypto.subtle.digest(
    'SHA-256',
    bytes('yomi-password-1|' + standardName(name))
  )
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    bytes(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  return hex(
    await globalThis.crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS },
      key,
      256
    )
  )
}
