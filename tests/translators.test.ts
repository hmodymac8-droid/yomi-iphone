// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * The translators, with no network and no real waiting: every answer has the shape the real service
 * gives, and time is a number that jumps to the next thing that is waiting for it.
 */

import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import {
  resetTranslators,
  translateTexts,
  TRANSLATORS
} from '../src/core/translation/translators/index'
import { clock, REQUEST_TIMEOUT } from '../src/core/translation/translators/http'
import {
  characters,
  decodeEntities,
  formLength,
  groups,
  pieces,
  utf8Bytes
} from '../src/core/translation/translators/text'
import { LANGUAGES } from '../src/core/translation/translators/languages'
import {
  TranslationError,
  type TranslateOptions,
  type TranslationErrorCode,
  type TranslatorId
} from '../src/core/translation/types'

// ---- time --------------------------------------------------------------------------------------

interface Timer {
  at: number
  run: () => void
}

const realClock = { ...clock }
let now = 0
let timers: Timer[] = []
/** False: time stands still until the test moves it. */
let running = true
let pumping = false

/** Lets everything that can happen without time passing happen. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
}

async function pump(): Promise<void> {
  if (pumping) return
  pumping = true
  for (;;) {
    await settle()
    const next = timers.toSorted((a, b) => a.at - b.at)[0]
    if (!running || !next) break
    timers = timers.filter((timer) => timer !== next)
    now = Math.max(now, next.at)
    next.run()
  }
  pumping = false
}

beforeEach(() => {
  now = 1000
  timers = []
  running = true
  clock.now = () => now
  clock.after = (ms, run) => {
    const timer = { at: now + ms, run }
    timers.push(timer)
    void pump()
    return () => {
      timers = timers.filter((other) => other !== timer)
    }
  }
  resetTranslators()
})

afterEach(() => {
  running = false
  Object.assign(clock, realClock)
})

// ---- the internet ------------------------------------------------------------------------------

interface Sent {
  at: number
  method: string
  url: URL
  /** The address without what comes after the question mark. */
  address: string
  headers: Headers
  form: URLSearchParams
  signal: AbortSignal
}

type Handler = (sent: Sent) => Response | Promise<Response>

function internet(handler: Handler): { sent: Sent[]; fetch: typeof fetch } {
  const sent: Sent[] = []
  return {
    sent,
    fetch: async (input, init) => {
      const url = new URL(String(input))
      assert.ok(init?.signal)
      const one: Sent = {
        at: now,
        method: init.method ?? 'GET',
        url,
        address: url.origin + url.pathname,
        headers: new Headers(init.headers),
        form: new URLSearchParams(init.body ? String(init.body) : ''),
        signal: init.signal
      }
      sent.push(one)
      return handler(one)
    }
  }
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status })
const html = (body: string, status = 200): Response => new Response(body, { status })
const lost = (): never => {
  throw new TypeError('fetch failed')
}
const never = (): Promise<Response> => new Promise(() => {})

const CHROME = 'https://clients5.google.com/translate_a/t'
const JSON_SERVICE = 'https://translate.googleapis.com/translate_a/single'
const PAGE = 'https://translate.google.com/m'

/** Each service "translating" into upper case, the way it really answers. */
const answers = {
  chrome: ({ form }: Sent) => json(form.getAll('q').map((q) => [q.toUpperCase(), 'en'])),
  googleJson: ({ form }: Sent) => {
    const text = form.get('q') ?? ''
    const middle = Math.ceil(text.length / 2)
    const parts = [text.slice(0, middle), text.slice(middle)]
    const translated = parts.map((part) => [part.toUpperCase(), part])
    return json([[...translated, [null, null, 'x']], null, 'en'])
  },
  googlePage: ({ url }: Sent) =>
    html(`<div class="result-container">${url.searchParams.get('q')?.toUpperCase()}</div>`),
  google: (sent: Sent): Response => {
    if (sent.address === CHROME) return answers.chrome(sent)
    return sent.address === PAGE ? answers.googlePage(sent) : answers.googleJson(sent)
  },
  mymemory: ({ url }: Sent) => json(memory(url.searchParams.get('q')?.toUpperCase() ?? '')),
  deepl: ({ form }: Sent) =>
    json({
      translations: form
        .getAll('text')
        .map((text) => ({ detected_source_language: 'EN', text: text.toUpperCase() }))
    })
}

function memory(text: string, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    responseData: { translatedText: text, match: 0.9 },
    responseStatus: 200,
    responseDetails: '',
    quotaFinished: false,
    matches: [],
    ...more
  }
}

const KEY = 'secret-key:fx'
const IDS: TranslatorId[] = ['google', 'mymemory', 'deepl']

function run(
  id: TranslatorId,
  texts: string[],
  net: { fetch: typeof fetch },
  target = 'ar',
  options: TranslateOptions = {}
): Promise<string[]> {
  return translateTexts(id, texts, target, { key: KEY, fetch: net.fetch, ...options })
}

async function failure(
  work: Promise<unknown>,
  code: TranslationErrorCode
): Promise<TranslationError> {
  const error = await work.then(
    () => assert.fail('it did not fail'),
    (reason: unknown) => reason
  )
  assert.ok(error instanceof TranslationError, String(error))
  assert.equal(error.code, code)
  return error
}

const isAbort = { name: 'AbortError' }

// ---- every translator --------------------------------------------------------------------------

test('the list: Google first, and only DeepL needs a key', () => {
  assert.deepEqual(
    TRANSLATORS.map(({ id }) => id),
    IDS
  )
  assert.deepEqual(
    TRANSLATORS.filter(({ needsKey }) => needsKey).map(({ id }) => id),
    ['deepl']
  )
  assert.equal(LANGUAGES.length, 98)
  assert.equal(new Set(LANGUAGES).size, LANGUAGES.length)
  for (const { name, company, targets } of TRANSLATORS) {
    assert.ok(name && company)
    for (const code of ['ar', 'en', 'fr', 'ko', 'zh', 'pt']) assert.ok(targets.includes(code))
    assert.ok(targets.every((code) => LANGUAGES.includes(code)))
  }
})

test('the languages each one cannot write', () => {
  const missing = (id: TranslatorId): string[] => {
    const targets = TRANSLATORS.find((item) => item.id === id)?.targets
    return LANGUAGES.filter((code) => !targets?.includes(code))
  }
  assert.deepEqual(missing('google'), ['ba'])
  assert.deepEqual(missing('mymemory'), [])
  assert.ok(missing('deepl').includes('hi'))
})

for (const id of IDS) {
  test(`${id}: every text on its own, in order, blank ones left as they are`, async () => {
    const net = internet(answers[id])
    const texts = ['- Where to?', '', 'Two\nlines & more', '  \n ', 'again', 'again']
    assert.deepEqual(await run(id, texts, net), [
      '- WHERE TO?',
      '',
      'TWO\nLINES & MORE',
      '  \n ',
      'AGAIN',
      'AGAIN'
    ])
    // Nothing was joined, and the text that came twice was sent once
    const sent = net.sent.flatMap(({ url, form }) =>
      [...url.searchParams, ...form].filter(([name]) => name === 'q' || name === 'text')
    )
    assert.deepEqual(
      sent.map(([, text]) => text),
      ['- Where to?', 'Two\nlines & more', 'again']
    )
    assert.equal(texts[0], '- Where to?') // the caller's own list is not changed
  })

  test(`${id}: nothing to translate, a language it cannot write: no request`, async () => {
    const net = internet(lost)
    assert.deepEqual(await run(id, ['', '  ', '\n'], net, 'xx'), ['', '  ', '\n'])
    assert.deepEqual(await run(id, [], net), [])
    for (const target of ['xx', 'auto', '', 'constructor', '__proto__']) {
      await failure(run(id, ['Hello'], net, target), 'language')
    }
    assert.equal(net.sent.length, 0)
  })

  test(`${id}: refused, tried again, then paused, longer each time up to a minute`, async () => {
    let refuse = true
    const net = internet((sent) => (refuse ? html('Too Many Requests', 429) : answers[id](sent)))
    for (const seconds of [5, 10, 20, 40, 60, 60]) {
      const before = net.sent.length
      assert.equal((await failure(run(id, ['Hello'], net), 'limit')).retryIn, seconds)
      assert.ok(net.sent.length - before >= 2) // not given up at the first refusal
      const after = net.sent.length
      now += 1000
      assert.equal((await failure(run(id, ['Hello'], net), 'limit')).retryIn, seconds - 1)
      assert.equal(net.sent.length, after) // paused: not asked at all
      now += seconds * 1000
    }
    refuse = false
    assert.deepEqual(await run(id, ['Hello'], net), ['HELLO'])
    refuse = true // it worked in between: the pauses start again from the shortest
    assert.equal((await failure(run(id, ['Hello'], net), 'limit')).retryIn, 5)
  })

  test(`${id}: one refusal is waited out`, async () => {
    let refusals = 1
    const net = internet((sent) =>
      refusals-- > 0 ? html('Too Many Requests', 429) : answers[id](sent)
    )
    assert.deepEqual(await run(id, ['Hello'], net), ['HELLO'])
  })

  test(`${id}: no connection and a broken server are 'network', and do not pause it`, async () => {
    for (const handler of [lost, () => html('Bad Gateway', 502)]) {
      await failure(run(id, ['Hello'], internet(handler)), 'network')
      assert.deepEqual(await run(id, ['Hello'], internet(answers[id])), ['HELLO'])
    }
  })

  test(`${id}: no answer in 15 seconds is 'network', even when fetch does not stop`, async () => {
    const net = internet(never)
    const start = now
    await failure(run(id, ['Hello'], net), 'network')
    assert.ok(now - start >= REQUEST_TIMEOUT && now - start < net.sent.length * 16_000)
    assert.ok(net.sent.every(({ signal }) => signal.aborted))
    // An answer that starts and never ends counts too
    const stuck = internet(() => new Response(new ReadableStream({})))
    await failure(run(id, ['Hello'], stuck), 'network')
  })

  test(`${id}: a malformed answer is a failure, never a wrong translation`, async () => {
    const wrong = [{ strange: true }, [], null, 5, [[7], [7]], { text: ['one'], code: 200 }]
    for (const body of wrong) {
      resetTranslators()
      const net = internet(() => json(body))
      const work = run(id, ['Hello', 'World'], net)
      const error = await work.then(
        () => assert.fail('it did not fail'),
        (reason: unknown) => reason
      )
      assert.ok(error instanceof TranslationError, String(error))
      assert.ok(['service', 'limit'].includes(error.code), error.code)
    }
  })

  test(`${id}: cancelled in a request: its own error, at once, and the next works`, async () => {
    running = false // no time passes
    const stopper = new AbortController()
    const net = internet((sent) => (net.sent.length === 1 ? never() : answers[id](sent)))
    const first = run(id, ['Hello'], net, 'ar', { signal: stopper.signal })
    const second = run(id, ['World'], net)
    const third = new AbortController()
    const waiting = run(id, ['Never'], net, 'ar', { signal: third.signal })
    const last = run(id, ['Last'], net)
    await settle()
    assert.equal(net.sent.length, 1) // the others wait for their turn
    third.abort()
    await assert.rejects(waiting, isAbort)
    stopper.abort()
    await assert.rejects(first, isAbort)
    assert.ok(net.sent[0].signal.aborted)
    running = true
    void pump()
    assert.deepEqual(await Promise.all([second, last]), [['WORLD'], ['LAST']])
  })

  test(`${id}: cancelled while waiting after a refusal, and before starting`, async () => {
    running = false
    const stopper = new AbortController()
    const reason = new Error('the reader turned the page')
    const refused = internet(() => html('Too Many Requests', 429))
    const work = run(id, ['Hello'], refused, 'ar', { signal: stopper.signal })
    await settle()
    const count = refused.sent.length
    assert.ok(count >= 1)
    stopper.abort(reason)
    await assert.rejects(work, (error) => error === reason)
    assert.equal(timers.length, 0) // nothing is left waiting
    const signal = AbortSignal.abort()
    await assert.rejects(run(id, ['Hello'], refused, 'ar', { signal }), isAbort)
    assert.equal(refused.sent.length, count)
    running = true
    assert.deepEqual(await run(id, ['Hello'], internet(answers[id])), ['HELLO']) // not paused
  })

  test(`${id}: calls made together still leave the gap between requests`, async () => {
    const net = internet(answers[id])
    const results = await Promise.all(['a', 'b', 'c', 'd'].map((text) => run(id, [text], net)))
    assert.deepEqual(results, [['A'], ['B'], ['C'], ['D']])
    const gap = { google: 350, mymemory: 400, deepl: 200 }[id]
    net.sent.slice(1).forEach(({ at }, i) => assert.ok(at - net.sent[i].at >= gap - 1e-6))
  })

  test(`${id}: no error repeats the text, the key or what the service said`, async () => {
    const secret = 'Private words'
    const body = { message: `${secret} ${KEY}`, errorMessage: secret, responseDetails: secret }
    const handlers: Handler[] = [
      () => {
        throw new TypeError(`failed: ${secret} ${KEY}`)
      },
      ...[200, 400, 401, 403, 404, 429, 456, 500].map((status) => () => json(body, status)),
      () => json({ ...body, code: 400 }),
      () => json({ ...body, responseStatus: '403' }),
      () => json({ ...body, errorCode: '60001' }, 400)
    ]
    for (const handler of handlers) {
      resetTranslators()
      const net = internet(handler)
      const error: unknown = await run(id, [secret], net).catch((reason: unknown) => reason)
      assert.ok(error instanceof TranslationError, String(error))
      const said = `${error.message} ${error.stack} ${JSON.stringify(error)} ${error.cause}`
      assert.ok(!said.includes(secret) && !said.includes(KEY), said)
    }
  })
}

test('one company never stands in for another', async () => {
  const hosts: Record<TranslatorId, RegExp> = {
    google: /\.(google|googleapis)\.com$/,
    mymemory: /\.translated\.net$/,
    deepl: /\.deepl\.com$/
  }
  for (const id of IDS) {
    for (const handler of [lost, () => html('no', 403), () => html('no', 429)]) {
      resetTranslators()
      const net = internet(handler)
      await assert.rejects(run(id, ['Hello'], net))
      assert.ok(net.sent.length > 0 && net.sent.every(({ url }) => hosts[id].test(url.hostname)))
    }
  }
})

test('an unknown translator is an error, not a crash', async () => {
  const net = internet(lost)
  await failure(run('constructor' as TranslatorId, ['Hello'], net), 'internal')
})

// ---- cutting and decoding ----------------------------------------------------------------------

test('a long text is cut between sentences, else at a space, else anywhere', () => {
  const sentences = 'One is here. Two is here! Three is here?'
  assert.deepEqual(pieces(sentences, 26, characters), [
    'One is here. Two is here!',
    'Three is here?'
  ])
  assert.deepEqual(pieces('これは一。これは二！これは三。', 10, characters), [
    'これは一。これは二！',
    'これは三。'
  ])
  assert.deepEqual(pieces('「行くぞ！」と言った。次。', 11, characters), [
    '「行くぞ！」と言った。',
    '次。'
  ])
  assert.deepEqual(pieces('word '.repeat(5).trim(), 10, characters), [
    'word word',
    'word word',
    'word'
  ])
  assert.deepEqual(pieces('abcdefgh', 3, characters), ['abc', 'def', 'gh'])
  assert.deepEqual(pieces('short', 10, characters), ['short'])
})

test('pieces fit in every unit, and no character is cut in two', () => {
  const whole = /^\P{Surrogate}*$/u
  const text = '빨리 여기서 도망치자😀😀 𠮷野家。No! مرحبا '.repeat(40)
  for (const size of [characters, utf8Bytes, formLength]) {
    for (const limit of [40, 61, 500]) {
      const cut = pieces(text, limit, size)
      assert.ok(cut.every((piece) => size(piece) <= limit && whole.test(piece)))
      assert.equal(cut.join('').replace(/\s/g, ''), text.replace(/\s/g, ''))
    }
  }
  assert.deepEqual(pieces('😀😀', 1, characters), ['😀', '😀']) // too small a limit still ends
})

test('requests are filled up to the limit, in size and in number', () => {
  assert.deepEqual(groups(['aa', 'bb', 'c', 'dddd'], 5, characters, 9), [
    ['aa', 'bb', 'c'],
    ['dddd']
  ])
  assert.deepEqual(groups(['a', 'b', 'c'], 9, characters, 2), [['a', 'b'], ['c']])
  assert.deepEqual(groups([], 9, characters, 2), [])
})

test('HTML entities are decoded once', () => {
  const said = decodeEntities('l&#39;homme &#x27;&amp;lt;&nbsp;&hellip;')
  assert.equal(said, "l'homme '&lt;\u00A0…")
  const unchanged = 'AT&T &unknown; &constructor; & '
  assert.equal(decodeEntities(`${unchanged}&#1114112;`), `${unchanged}\uFFFD`)
})

// ---- Google ------------------------------------------------------------------------------------

test('google: one request in the shape the Chrome extension sends', async () => {
  const net = internet(answers.google)
  await run('google', ['- Where to?', '- Home.'], net, 'zh')
  assert.equal(net.sent.length, 1)
  const [{ address, url, form, method }] = net.sent
  assert.deepEqual([method, address], ['POST', CHROME])
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client: 'dict-chrome-ex',
    sl: 'auto',
    tl: 'zh-CN'
  })
  assert.deepEqual(form.getAll('q'), ['- Where to?', '- Home.'])
})

test('google: one text answered without the list around it; texts without a language', async () => {
  const bare = internet(() => json(['مرحبا', 'en']))
  assert.deepEqual(await run('google', ['Hello'], bare), ['مرحبا'])
  const plain = internet(() => json(['أ', '']))
  assert.deepEqual(await run('google', ['A', 'B'], plain), ['أ', 'B']) // an empty answer: the text
})

test('google: at most 4000 characters in a request, and a longer text in pieces', async () => {
  const net = internet(answers.google)
  const long = 'This is one sentence. '.repeat(400).trim()
  const texts = [...Array.from({ length: 9 }, (_, i) => `${i}`.repeat(1000)), long]
  assert.deepEqual(
    await run('google', texts, net),
    texts.map((text) => text.toUpperCase())
  )
  assert.equal(net.sent.length, 5)
  assert.ok(net.sent.every(({ form }) => form.getAll('q').join('').length <= 4000))
  const japanese = '長い文です。'.repeat(1000) // put back together without spaces
  assert.deepEqual(await run('google', [japanese], net, 'ja'), [japanese])
})

test('google: a service that is broken: the next is asked, one text at a time', async () => {
  const net = internet((sent) => (sent.address === CHROME ? html('odd') : answers.google(sent)))
  assert.deepEqual(await run('google', ['Hello', 'World'], net), ['HELLO', 'WORLD'])
  assert.deepEqual(
    net.sent.map(({ address }) => address),
    [CHROME, JSON_SERVICE, JSON_SERVICE]
  )
  assert.deepEqual(
    net.sent.slice(1).map(({ form }) => form.getAll('q')),
    [['Hello'], ['World']]
  )
  assert.equal(net.sent[1].url.searchParams.get('client'), 'gtx')
  assert.equal(net.sent[1].url.searchParams.get('dt'), 't')
  net.sent.slice(1).forEach(({ at }, i) => assert.ok(at - net.sent[i].at >= 350))
})

test('google: "too many requests" is waited out, never taken to another of its services', async () => {
  const net = internet((sent) => (sent.address === CHROME ? html('', 429) : answers.google(sent)))
  assert.equal((await failure(run('google', ['Hello'], net), 'limit')).retryIn, 5)
  assert.ok(net.sent.length > 1 && net.sent.every(({ address }) => address === CHROME))

  resetTranslators()
  const second = internet((sent) =>
    sent.address === CHROME
      ? html('odd')
      : sent.address === JSON_SERVICE
        ? html('', 429)
        : answers.google(sent)
  )
  assert.equal((await failure(run('google', ['Hello'], second), 'limit')).retryIn, 5)
  assert.ok(second.sent.every(({ address }) => address !== PAGE))
})

test('google: what was already translated is not asked for again after a refusal', async () => {
  let refused = false
  const net = internet((sent) => {
    if (sent.address === CHROME) return html('odd')
    if (sent.form.get('q') === 'B' && !refused) {
      refused = true
      return html('', 429)
    }
    return answers.google(sent)
  })
  assert.deepEqual(await run('google', ['a', 'B', 'c'], net), ['A', 'B', 'C'])
  const asked = net.sent.filter(({ address }) => address !== CHROME)
  assert.deepEqual(
    asked.map(({ form }) => form.get('q')),
    ['a', 'B', 'B', 'c']
  )
})

test('google: a malformed answer leaves that service alone for 5 minutes', async () => {
  const net = internet((sent) =>
    sent.address === CHROME ? json([['only one', 'en']]) : answers.google(sent)
  )
  const addresses = async (): Promise<string[]> => {
    net.sent.length = 0
    assert.deepEqual(await run('google', ['a', 'b'], net), ['A', 'B'])
    return net.sent.map(({ address }) => address)
  }
  assert.deepEqual(await addresses(), [CHROME, JSON_SERVICE, JSON_SERVICE])
  assert.deepEqual(await addresses(), [JSON_SERVICE, JSON_SERVICE])
  now += 301_000
  assert.equal((await addresses())[0], CHROME)
})

test('google: a passing fault does not; only that request goes elsewhere', async () => {
  for (const fault of [lost, () => html('', 503), never]) {
    resetTranslators()
    let faulty = true
    const net = internet((sent) =>
      faulty && sent.address === CHROME ? fault() : answers.google(sent)
    )
    assert.deepEqual(await run('google', ['Hello'], net), ['HELLO'])
    assert.equal(net.sent.at(-1)?.address, JSON_SERVICE)
    faulty = false
    assert.deepEqual(await run('google', ['Hello'], net), ['HELLO'])
    assert.equal(net.sent.at(-1)?.address, CHROME)
  }
})

test('google: the web page is the last one, and its entities are decoded', async () => {
  for (const broken of [true, false]) {
    resetTranslators()
    const net = internet(({ address }) => {
      if (address !== PAGE) return broken ? html('not JSON') : lost()
      const result = '<div class="result-container">L&#39;homme<br>&amp; moi</div>'
      return html(`<div class="x"></div>${result}`)
    })
    assert.deepEqual(await run('google', ['The man'], net, 'he'), ["L'homme\n& moi"])
    const page = net.sent[2]
    const query = Object.fromEntries(page.url.searchParams)
    assert.deepEqual(query, { tl: 'iw', sl: 'auto', q: 'The man' })
    net.sent.length = 0
    await run('google', ['Again'], net)
    assert.equal(net.sent.length, broken ? 1 : 3)
  }
  resetTranslators()
  await failure(
    run(
      'google',
      ['Hello'],
      internet(() => html('<html>changed</html>'))
    ),
    'service'
  )
})

test('google: a slow service is not waited for again by every text', async () => {
  const net = internet((sent) => (sent.address === PAGE ? answers.google(sent) : never()))
  const start = now
  assert.deepEqual(await run('google', ['a', 'b', 'c', 'd'], net), ['A', 'B', 'C', 'D'])
  assert.ok(now - start < 35_000)
})

test('google: a long text goes to the web page in addresses that are not too long', async () => {
  const net = internet((sent) => (sent.address === PAGE ? answers.google(sent) : html('not JSON')))
  const text = '여기서 도망치자. '.repeat(300).trim()
  assert.deepEqual(await run('google', [text], net, 'en'), [text])
  assert.ok(net.sent.length > 3)
  assert.ok(net.sent.every(({ url }) => url.href.length < 6200))
})

// ---- the languages -----------------------------------------------------------------------------

test('each service is told the language by its own name for it', async () => {
  const expected: Record<TranslatorId, Record<string, string>> = {
    google: { ary: 'ar', zh: 'zh-CN', yue: 'zh-TW', he: 'iw', jw: 'jw', nn: 'no', fr: 'fr' },
    mymemory: { ary: 'ar', zh: 'zh-CN', yue: 'zh-TW', jw: 'jv', fr: 'fr' },
    deepl: { en: 'EN-US', pt: 'PT-BR', zh: 'ZH-HANS', yue: 'ZH-HANT', no: 'NB', fr: 'FR' }
  }
  for (const id of IDS) {
    for (const [ours, theirs] of Object.entries(expected[id])) {
      const net = internet(answers[id])
      await run(id, ['Hello'], net, ours)
      const { url, form } = net.sent[net.sent.length - 1]
      const told =
        url.searchParams.get('tl') ??
        url.searchParams.get('lang') ??
        url.searchParams.get('langpair')?.split('|')[1] ??
        form.get('to') ??
        form.get('target') ??
        form.get('target_lang')
      assert.equal(told, theirs, `${id} ${ours}`)
    }
  }
})

// ---- MyMemory ----------------------------------------------------------------------------------

test('mymemory: one request a text, the source found by it, and no email', async () => {
  const net = internet(answers.mymemory)
  await run('mymemory', ['hi', 'bye'], net)
  assert.equal(net.sent.length, 2)
  assert.equal(net.sent[0].address, 'https://api.mymemory.translated.net/get')
  assert.deepEqual(Object.fromEntries(net.sent[0].url.searchParams), {
    q: 'hi',
    langpair: 'autodetect|ar'
  })
})

test('mymemory: an exact or a machine translation beats a longer remembered sentence', async () => {
  const longer = { segment: 'Oh, I know - Where to?', translation: 'WRONG', match: 0.99 }
  const machine = { segment: '- Where to?', translation: '', match: 0.85, 'created-by': 'MT!' }
  const matches: Record<string, unknown>[] = [
    longer,
    machine, // an empty one is not used
    { ...machine, segment: 'x', translation: 'MT' }
  ]
  const net = internet(() => json(memory('WRONG', { matches })))
  assert.deepEqual(await run('mymemory', ['- Where to?'], net), ['MT'])
  matches.push({ segment: '-  where TO? ', translation: 'low', match: '0.5' })
  matches.push({ segment: '- Where to?', translation: 'high', match: 1 })
  assert.deepEqual(await run('mymemory', ['- Where to?'], net), ['high'])
})

test('mymemory: entities are decoded, and 500 bytes a request is never passed', async () => {
  const entities = internet(() => json(memory('l&#39;homme')))
  assert.deepEqual(await run('mymemory', ['the man'], entities, 'fr'), ["l'homme"])
  const net = internet(answers.mymemory)
  const text = '빨리 여기서 도망치자. '.repeat(30).trim()
  assert.deepEqual(await run('mymemory', [text], net), [text])
  const sizes = net.sent.map(({ url }) => utf8Bytes(url.searchParams.get('q') ?? ''))
  assert.ok(sizes.length > 1 && sizes.every((size) => size <= 500 && size > 0))
})

test("mymemory: the day's limit says when to come back", async () => {
  const warning =
    'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN ' +
    '10 HOURS 20 MINUTES 07 SECONDS VISIT HTTPS://MYMEMORY.TRANSLATED.NET/DOC/USAGELIMITS.PHP'
  const replies = [
    () => json(memory(warning, { responseStatus: 429 }), 429),
    () => json(memory(warning, { quotaFinished: true })),
    () => json(memory('', { responseDetails: warning, responseStatus: '429' }))
  ]
  for (const reply of replies) {
    const net = internet(reply)
    assert.equal((await failure(run('mymemory', ['hi'], net), 'limit')).retryIn, 37_207)
    assert.equal(net.sent.length, 1) // not asked again
  }
  const silent = internet(() => json(memory('x', { quotaFinished: true })))
  assert.equal((await failure(run('mymemory', ['hi'], silent), 'limit')).retryIn, 3600)
})

test('mymemory: text already in the language stays; other errors inside an HTTP 200', async () => {
  const reply = (message: string, inDetails: boolean): { fetch: typeof fetch } =>
    internet(() =>
      json(
        memory(inDetails ? '' : message, {
          responseStatus: '403',
          responseDetails: inDetails ? message : ''
        })
      )
    )
  for (const inDetails of [true, false]) {
    const same = reply('PLEASE SELECT TWO DISTINCT LANGUAGES', inDetails)
    assert.deepEqual(await run('mymemory', ['bonjour'], same, 'fr'), ['bonjour'])
    const invalid = reply("'XX' IS AN INVALID TARGET LANGUAGE", inDetails)
    await failure(run('mymemory', ['hi'], invalid), 'language')
    await failure(run('mymemory', ['hi'], reply('SOMETHING ELSE', inDetails)), 'service')
  }
})

// ---- DeepL -------------------------------------------------------------------------------------

test('deepl: many texts in one request, the key only in its header', async () => {
  const net = internet(answers.deepl)
  assert.deepEqual(await run('deepl', ['a', 'b', '', 'c'], net, 'en', { key: ' abc:fx\n' }), [
    'A',
    'B',
    '',
    'C'
  ])
  assert.equal(net.sent.length, 1)
  const [{ address, url, form, headers }] = net.sent
  assert.equal(address, 'https://api-free.deepl.com/v2/translate')
  assert.equal(url.search, '')
  assert.equal(headers.get('Authorization'), 'DeepL-Auth-Key abc:fx')
  assert.deepEqual(
    [...form],
    [
      ['text', 'a'],
      ['text', 'b'],
      ['text', 'c'],
      ['target_lang', 'EN-US'],
      ['preserve_formatting', '1']
    ]
  )
  await run('deepl', ['a'], net, 'ar', { key: 'abc' })
  assert.equal(net.sent[1].address, 'https://api.deepl.com/v2/translate')
})

test('deepl: 50 texts a request, and never more bytes than it takes', async () => {
  const net = internet(answers.deepl)
  await run(
    'deepl',
    Array.from({ length: 120 }, (_, i) => `t${i}`),
    net
  )
  assert.equal(net.sent.length, 3)
  net.sent.length = 0
  const long = Array.from({ length: 12 }, (_, i) => `${i} ` + '빨리 도망치자. '.repeat(250).trim())
  assert.deepEqual(await run('deepl', long, net), long)
  assert.ok(net.sent.length > 1)
  assert.ok(net.sent.every(({ form }) => form.toString().length < 128 * 1024))
})

test('deepl: no key, a wrong one, its quota, a language it lacks', async () => {
  const none = internet(lost)
  for (const key of [undefined, '', '  ', 'two words', 'line\nbreak', 'مفتاح']) {
    const error = await failure(run('deepl', ['Hello'], none, 'ar', { key }), 'key')
    assert.ok(!key?.trim() || !error.message.includes(key))
  }
  assert.equal(none.sent.length, 0)
  const reply = (status: number): { fetch: typeof fetch } =>
    internet(() => json({ message: 'nope' }, status))
  await failure(run('deepl', ['Hello'], reply(401)), 'key')
  await failure(run('deepl', ['Hello'], reply(403)), 'key')
  assert.equal((await failure(run('deepl', ['Hello'], reply(456)), 'limit')).retryIn, 3600)
  await failure(run('deepl', ['Hello'], reply(400)), 'language')
  await failure(run('deepl', ['Hello'], reply(413)), 'service')
})

// ---- the real clock ----------------------------------------------------------------------------

test('with the real clock too: the gap is kept, and a wait can be cancelled', async () => {
  Object.assign(clock, realClock)
  const net = internet(answers.deepl)
  const start = performance.now()
  await Promise.all([run('deepl', ['a'], net), run('deepl', ['b'], net)])
  assert.ok(performance.now() - start >= 195)
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 20)
  const refused = internet(() => html('', 429))
  await assert.rejects(run('mymemory', ['a'], refused, 'ar', { signal: stopper.signal }), isAbort)
  assert.ok(performance.now() - start < 900) // the wait it was in is a second long
})
