/* What the account screens (src/renderer/src/components/Account.tsx) use; src/web/account.ts provides it. */

/** Shown once, when they are made. Each works once. */
export interface Codes {
  /** Sign in without the password. */
  login: string[]
  /** Set a new password: the main one, then the spare. */
  reset: string[]
}

export interface AccountState {
  /** The account this browser is signed in to; null: none. */
  name: string | null
  /** Signed out from elsewhere (a new password, "sign out everywhere"): sign in again to go on saving. */
  expired: boolean
  /** Changes not saved to the account yet. */
  waiting: number
  /** When everything was last in step (0: not yet). */
  syncedAt: number
  /** Why saving isn't working right now. */
  problem: '' | 'offline' | 'full'
}

export type AccountError =
  | 'empty' // no name or no password
  | 'taken'
  | 'wrong'
  | 'wait'
  | 'full'
  | 'signed_out'
  | 'offline'
  | 'storage' // this browser doesn't keep anything, so it would be signed out again at once
  | 'invalid'

export type Result<T = object> =
  ({ ok: true } & T) | { ok: false; error: AccountError; wait?: number }

export interface AccountApi {
  state(): AccountState
  onState(cb: (s: AccountState) => void): () => void
  create(name: string, password: string): Promise<Result<{ codes: Codes }>>
  signIn(name: string, password: string): Promise<Result>
  /** With a login code; `code` is its replacement. */
  signInWithCode(name: string, code: string): Promise<Result<{ code: string }>>
  /** Sets a new password with a reset code and signs in; `code` is its replacement. */
  reset(name: string, code: string, password: string): Promise<Result<{ code: string }>>
  /** New codes; the earlier ones stop working. */
  newCodes(password: string): Promise<Result<{ codes: Codes }>>
  changePassword(password: string, next: string): Promise<Result>
  /** Saves what is waiting first. False: that didn't work, so nothing was done (unless `anyway`). */
  signOut(everywhere: boolean, anyway: boolean): Promise<boolean>
  remove(password: string): Promise<Result>
}
