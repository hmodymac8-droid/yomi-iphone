/* The accounts database (supabase/migrations/…_web_accounts.sql) in a local Postgres: what it does, and attacks on it. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const hex = (s: string): string => createHash('sha256').update(s).digest('hex')
type Json = Record<string, unknown> & {
  ok?: boolean
  error?: string
  wait?: number
  token: string
  id: string
  code: string
  codes: { login: string[]; reset: string[] }
  saved: { kind: string; key: string; rev: number }[]
  items: { kind: string; key: string; rev: number; value?: unknown }[]
  rev: number
  more: boolean
}

const db = new PGlite({ extensions: { pgcrypto } })
await db.exec(
  'create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;'
)
await db.exec(readFileSync('supabase/migrations/20261129000100_web_accounts.sql', 'utf8'))

/** Calls a function as a visitor of the website would, from an address. */
let ip = 0
const freshIp = (): string => `10.0.${(ip += 1) >> 8}.${ip & 255}`
async function call(fn: string, args: Record<string, unknown>, from = freshIp()): Promise<Json> {
  const names = Object.keys(args)
  await db.query("select set_config('request.headers', $1, false)", [
    JSON.stringify({ 'cf-connecting-ip': from, 'x-forwarded-for': '1.2.3.4' })
  ])
  await db.exec('set role anon')
  try {
    const r = await db.query<{ r: Json }>(
      `select public.web_account_${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`,
      names.map((n) => (n === 'p_changes' ? JSON.stringify(args[n]) : args[n]))
    )
    return r.rows[0].r
  } finally {
    await db.exec('reset role')
  }
}
const create = (name: string, pass = 'p', from?: string): Promise<Json> =>
  call('create', { p_name: name, p_key: hex(name), p_pass: hex(pass) }, from)
const signIn = (name: string, pass = 'p', from?: string): Promise<Json> =>
  call('sign_in', { p_key: hex(name), p_pass: hex(pass) }, from)
const sync = (token: string, since = 0, changes: unknown[] = []): Promise<Json> =>
  call('sync', { p_token: token, p_since: since, p_changes: changes })
const item = (key: string, value: unknown, base = 0, kind = 'progress'): unknown => ({
  kind,
  key,
  value,
  base
})
const count = async (sql: string): Promise<number> =>
  (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`)).rows[0].n

test('an account, its codes, and signing in', async () => {
  const a = await create('أحمد 😀', '1')
  assert.equal(a.ok, true)
  assert.match(a.token, /^[0-9a-f]{64}$/)
  assert.equal(a.codes.login.length, 5)
  assert.equal(a.codes.reset.length, 2)
  const all = [...a.codes.login, ...a.codes.reset]
  assert.equal(new Set(all).size, 7)
  for (const c of all) assert.match(c, /^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/)

  assert.equal((await create('أحمد 😀', 'other')).error, 'taken')
  assert.equal((await signIn('أحمد 😀', '1')).ok, true)
  assert.equal((await signIn('أحمد 😀', '2')).error, 'wrong')
  assert.deepEqual(
    await signIn('nobody'),
    { error: 'wrong' },
    'the same answer as a wrong password'
  )
})

test('nothing that could sign someone in is kept as it is', async () => {
  const a = await create('secretive', 'my password')
  const dump = JSON.stringify(
    (
      await db.query(
        `select (select json_agg(x) from web_private.accounts x) as a, (select json_agg(x) from web_private.codes x) as c,
                (select json_agg(x) from web_private.sessions x) as s, (select json_agg(x) from web_private.tries x) as t`
      )
    ).rows
  )
  assert.ok(!dump.includes(a.token))
  assert.ok(!dump.includes(hex('my password')))
  for (const c of [...a.codes.login, ...a.codes.reset]) {
    assert.ok(!dump.includes(c))
    assert.ok(!dump.includes(c.replace(/-/g, '')))
  }
  assert.ok(!/10\.0\.\d+\.\d+/.test(dump), 'no visitor addresses')
})

test('a login code works once, however it is typed, and is replaced', async () => {
  const a = await create('coder')
  const use = (p_code: string): Promise<Json> =>
    call('code_sign_in', { p_key: hex('coder'), p_code })
  const typed = a.codes.login[2]
    .toLowerCase()
    .replace(/-/g, ' ')
    .replace(/0/g, 'o')
    .replace(/1/g, 'l')
  const r = await use(typed)
  assert.equal(r.ok, true)
  assert.ok((await sync(r.token)).ok)
  assert.notEqual(r.code, a.codes.login[2])
  assert.equal((await use(a.codes.login[2])).error, 'wrong', 'used already')
  assert.equal((await use(r.code)).ok, true, 'its replacement works')
  assert.equal((await use(a.codes.login[0])).ok, true, 'the others still work')
  assert.equal((await use(a.codes.reset[0])).error, 'wrong', 'a reset code is not a login code')
  assert.equal((await use('')).error, 'wrong')
  assert.equal(
    (await call('code_sign_in', { p_key: hex('someone else'), p_code: a.codes.login[1] })).error,
    'wrong',
    "another account's code"
  )
  assert.equal(
    await count("web_private.codes where kind = 'login' and account_id = '" + a.id + "'"),
    5
  )
})

test('a reset code sets a new password once, signs other devices out, and is replaced', async () => {
  const a = await create('forgetful', 'old')
  const reset = (p_code: string, pass: string): Promise<Json> =>
    call('reset', { p_key: hex('forgetful'), p_code, p_pass: hex(pass) })
  assert.equal((await reset(a.codes.login[0], 'x')).error, 'wrong', 'a login code can’t do it')
  const r = await reset(a.codes.reset[1], 'new')
  assert.equal(r.ok, true)
  assert.equal((await sync(a.token)).error, 'signed_out')
  assert.equal((await sync(r.token)).ok, true)
  assert.equal((await signIn('forgetful', 'old')).error, 'wrong')
  assert.equal((await signIn('forgetful', 'new')).ok, true)
  assert.equal((await reset(a.codes.reset[1], 'x')).error, 'wrong', 'used already')
  assert.equal((await reset(r.code, 'newer')).ok, true, 'its replacement works')
  assert.equal((await reset(a.codes.reset[0], 'newest')).ok, true, 'and the other one')
})

test('new codes, a new password and deleting need the password, not just being signed in', async () => {
  const a = await create('careful', 'right')
  const p_token = a.token
  for (const fn of ['new_codes', 'delete'])
    assert.equal((await call(fn, { p_token, p_pass: hex('wrong') })).error, 'wrong', fn)
  assert.equal(
    (await call('change_password', { p_token, p_pass: hex('wrong'), p_new: hex('mine') })).error,
    'wrong'
  )
  assert.equal((await call('new_codes', { p_token, p_pass: null })).error, 'wrong')
  assert.equal(
    (await call('new_codes', { p_token: hex('x'), p_pass: hex('right') })).error,
    'signed_out'
  )

  const fresh = await call('new_codes', { p_token, p_pass: hex('right') })
  assert.equal(fresh.codes.login.length, 5)
  assert.equal(
    (await call('code_sign_in', { p_key: hex('careful'), p_code: a.codes.login[0] })).error,
    'wrong',
    'the earlier codes stopped working'
  )
  const other = await signIn('careful', 'right')
  assert.equal(
    (await call('change_password', { p_token, p_pass: hex('right'), p_new: hex('changed') })).ok,
    true
  )
  assert.equal((await sync(other.token)).error, 'signed_out')
  assert.equal((await sync(p_token)).ok, true)

  await sync(p_token, 0, [item('https://x/1', { a: 1 })])
  assert.equal((await call('delete', { p_token, p_pass: hex('changed') })).ok, true)
  assert.equal((await signIn('careful', 'changed')).error, 'wrong')
  for (const t of ['codes', 'sessions', 'items'])
    assert.equal(await count(`web_private.${t} where account_id = '${a.id}'`), 0, t)
})

test('two devices: changes travel, and neither overwrites the other unseen', async () => {
  const a = await create('reader')
  const b = await signIn('reader')
  const s1 = await sync(a.token, 0, [
    item('https://x/1', { pos: 1 }),
    item('all', { l: 'ar' }, 0, 'settings')
  ])
  assert.equal(s1.saved.length, 2)
  assert.ok(
    s1.items.every((i) => !('value' in i)),
    'its own changes come back without their contents'
  )
  assert.equal(s1.more, false)

  const s2 = await sync(b.token, 0)
  assert.deepEqual(
    s2.items.map((i) => [i.key, i.value]),
    [
      ['https://x/1', { pos: 1 }],
      ['all', { l: 'ar' }]
    ]
  )
  const at = s2.items[0].rev
  const s3 = await sync(b.token, s2.rev, [item('https://x/1', { pos: 2 }, at)])
  assert.equal(s3.saved.length, 1)
  // the first device hasn't seen that yet: its change is not saved, and it gets the newer one
  const s4 = await sync(a.token, s1.rev, [item('https://x/1', { pos: 9 }, at)])
  assert.equal(s4.saved.length, 0)
  assert.deepEqual(s4.items[0].value, { pos: 2 })
  const s5 = await sync(a.token, s4.rev, [item('https://x/1', null, s4.items[0].rev)])
  assert.equal(s5.saved.length, 1)
  assert.equal((await sync(b.token, s3.rev)).items[0].value, null, 'removed everywhere')
  assert.deepEqual((await sync(b.token, 999)).items, [])
})

test('a long list comes in pieces, with nothing missed', async () => {
  const a = await create('collector')
  for (let i = 0; i < 3; i++) {
    const part = Array.from({ length: 80 }, (_, n) =>
      item(`https://x/${i}/${n}`, { n }, 0, 'follow')
    )
    assert.equal((await sync(a.token, i * 80, part)).saved.length, 80)
  }
  const seen = new Set<string>()
  let since = 0
  for (let i = 0; i < 10; i++) {
    const r = await sync(a.token, since)
    r.items.forEach((x) => seen.add(x.key))
    since = r.rev
    if (!r.more) break
  }
  assert.equal(seen.size, 240)
})

test('nobody can reach another account’s things', async () => {
  const a = await create('victim')
  const b = await create('attacker')
  await sync(a.token, 0, [item('https://private/1', { secret: 'abc' })])
  assert.ok(!JSON.stringify(await sync(b.token)).includes('abc'))
  // the same key belongs to each account on its own
  assert.equal((await sync(b.token, 0, [item('https://private/1', { mine: 1 })])).saved.length, 1)
  assert.deepEqual((await sync(a.token)).items[0].value, { secret: 'abc' })
  // an account named inside a change is ignored
  await sync(b.token, 0, [{ ...(item('https://private/2', { x: 1 }) as object), account_id: a.id }])
  assert.equal((await sync(a.token)).items.length, 1)
  for (const bad of ['', 'x', "' or 1=1 --", a.id, hex('guess'), a.token.toUpperCase() + ' ', null])
    assert.equal((await sync(bad as string)).error, 'signed_out', String(bad))
  // signing out ends that device only; or every one
  const b2 = await signIn('attacker')
  await call('sign_out', { p_token: b.token })
  assert.equal((await sync(b.token)).error, 'signed_out')
  assert.equal((await sync(b2.token)).ok, true)
  await call('sign_out', { p_token: b2.token, p_everywhere: true })
  assert.equal((await sync(b2.token)).error, 'signed_out')
  assert.equal((await sync(a.token)).ok, true)
})

test('visitors and signed-in users of the project can’t touch the tables or the helpers', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role)
    for (const t of ['accounts', 'codes', 'sessions', 'items', 'tries']) {
      await assert.rejects(db.query(`select * from web_private.${t}`), /permission denied/, t)
      await assert.rejects(db.query(`delete from web_private.${t}`), /permission denied/, t)
    }
    for (const f of [
      "new_session('00000000-0000-0000-0000-000000000000')",
      "make_codes('00000000-0000-0000-0000-000000000000')",
      "account_of('x')",
      'new_code()',
      "confirm('x', 'x')"
    ])
      await assert.rejects(db.query(`select web_private.${f}`), /permission denied/, f)
    await db.exec('reset role')
  }
  await db.exec('set role authenticated')
  await assert.rejects(db.query("select public.web_account_sync('x', 0)"), /permission denied/)
  await db.exec('reset role')
  // even if someone were given the schema by mistake, row level security still shows nothing
  await db.exec(
    'grant usage on schema web_private to anon; grant select on all tables in schema web_private to anon; set role anon'
  )
  for (const t of ['accounts', 'codes', 'sessions', 'items', 'tries'])
    assert.equal(await count('web_private.' + t), 0, t)
  await db.exec(
    'reset role; revoke all on all tables in schema web_private from anon; revoke usage on schema web_private from anon'
  )
  const open = await db.query<{ f: string; path: string[] | null }>(
    `select proname as f, proconfig as path from pg_proc where prosecdef and pronamespace = 'public'::regnamespace`
  )
  assert.equal(open.rows.length, 9)
  for (const r of open.rows) assert.deepEqual(r.path, ['search_path=""'], r.f)
})

test('guessing is stopped: passwords, codes, and making lots of accounts', async () => {
  await create('target', 'secret')
  const one = freshIp()
  for (let i = 0; i < 10; i++) assert.equal((await signIn('target', 'no' + i, one)).error, 'wrong')
  const stopped = await signIn('target', 'secret', one)
  assert.equal(stopped.error, 'wait', 'even with the right password now')
  assert.ok(stopped.wait! > 800 && stopped.wait! <= 900)
  assert.equal((await signIn('target', 'secret')).ok, true, 'its owner elsewhere is not locked out')

  // from many places: the account itself is protected, and its codes still work
  const b = await create('popular', 'secret')
  let wrong = 0
  for (let i = 0; i < 70; i++) if ((await signIn('popular', 'x' + i)).error === 'wrong') wrong++
  assert.equal(wrong, 60)
  assert.equal(
    (await call('code_sign_in', { p_key: hex('popular'), p_code: b.codes.login[0] })).ok,
    true
  )

  const two = freshIp()
  const guess = (): Promise<Json> =>
    call('code_sign_in', { p_key: hex('target'), p_code: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE' }, two)
  for (let i = 0; i < 20; i++) assert.equal((await guess()).error, 'wrong')
  assert.equal((await guess()).error, 'wait')
  assert.equal(
    (await call('reset', { p_key: hex('target'), p_code: 'x', p_pass: hex('x') }, two)).error,
    'wait',
    'both kinds of code share the limit'
  )

  const three = freshIp()
  for (let i = 0; i < 10; i++) assert.equal((await create('bot' + i, 'p', three)).ok, true)
  assert.equal((await create('bot10', 'p', three)).error, 'wait')
  // a made-up x-forwarded-for doesn't give a fresh start; and a home's IPv6 addresses are one visitor
  const v6 = (n: number): string => `2001:db8:1:2::${n.toString(16)}`
  for (let i = 0; i < 10; i++) assert.equal((await create('six' + i, 'p', v6(i + 1))).ok, true)
  assert.equal((await create('six10', 'p', v6(99))).error, 'wait')

  // confirming the password is limited too, for someone holding a signed-in device
  const c = await create('lent device', 'secret')
  for (let i = 0; i < 10; i++)
    await call('new_codes', { p_token: c.token, p_pass: hex('guess' + i) })
  assert.equal((await call('new_codes', { p_token: c.token, p_pass: hex('secret') })).error, 'wait')
})

test('what is sent is checked, and sizes are limited; a refused batch saves nothing', async () => {
  const a = await create('limits')
  const bad: unknown[] = [
    { kind: 'accounts', key: 'x', value: {}, base: 0 },
    { kind: 'progress', key: '', value: {}, base: 0 },
    { kind: 'progress', key: 'x'.repeat(701), value: {}, base: 0 },
    { kind: 'progress', key: 5, value: {}, base: 0 },
    { kind: 'progress', key: 'x', value: 'text', base: 0 },
    { kind: 'progress', key: 'x', value: [], base: 0 },
    { kind: 'progress', key: 'x', value: {}, base: -1 },
    { kind: 'progress', key: 'x', value: {}, base: 1.5 },
    { kind: 'progress', key: 'x', value: {}, base: '0' },
    { kind: 'progress', key: 'x', value: {} },
    { kind: 'progress', key: 'x', value: { big: 'x'.repeat(300000) }, base: 0 },
    'text',
    null,
    7
  ]
  for (const b of bad) {
    const r = await sync(a.token, 0, [item('https://ok/1', { ok: 1 }), b])
    assert.equal(r.error, 'invalid', JSON.stringify(b)?.slice(0, 60))
  }
  assert.equal((await sync(a.token, 0, { not: 'a list' } as never)).error, 'invalid')
  assert.equal(
    (
      await sync(
        a.token,
        0,
        Array.from({ length: 101 }, (_, i) => item('k' + i, {}))
      )
    ).error,
    'invalid'
  )
  assert.equal((await sync(a.token)).items.length, 0)

  // about 4 MB for an account
  const big = { t: 'x'.repeat(280000) }
  let saved = 0
  let full = ''
  for (let i = 0; i < 20 && !full; i++) {
    const r = await sync(a.token, 0, [item('https://big/' + i, big)])
    if (r.error) full = r.error
    else saved++
  }
  assert.equal(full, 'full')
  assert.equal(saved, 14)
  assert.equal(await count(`web_private.items where account_id = '${a.id}'`), 14)
  assert.equal((await sync(a.token, 0, [])).ok, true, 'reading still works')

  for (const p_key of ['', 'x', hex('x').toUpperCase(), null])
    assert.equal(
      (await call('create', { p_name: 'x', p_key, p_pass: hex('x') })).error,
      'invalid',
      String(p_key)
    )
  assert.equal(
    (await call('create', { p_name: 'x'.repeat(201), p_key: hex('long'), p_pass: hex('x') })).error,
    'invalid'
  )
})

test('too many requests from one account are slowed down, and old sign-ins end by themselves', async () => {
  const a = await create('busy')
  for (let i = 0; i < 120; i++) assert.equal((await sync(a.token)).ok, true)
  assert.equal((await sync(a.token)).error, 'wait')

  const b = await create('away')
  await db.query(
    `update web_private.sessions set used_at = now() - interval '181 days' where account_id = $1`,
    [b.id]
  )
  assert.equal((await sync(b.token)).error, 'signed_out')
  const many: string[] = []
  for (let i = 0; i < 21; i++) many.push((await signIn('away', 'p')).token)
  assert.equal(await count(`web_private.sessions where account_id = '${b.id}'`), 20)
  assert.equal((await sync(many[20])).ok, true, 'the newest is kept')
})
