import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addVote,
  isBlocked,
  isCareless,
  noVotes,
  packNames,
  tagVerdict,
  unpackNames,
  type NameList
} from '../src/core/contentFilter.ts'

test('adult, Boys’ Love and Girls’ Love genres are recognised however a site writes them', () => {
  const strong =
    "Adult|18+|R-18|Adults Only|Smut|Hentai|Erotica|Explicit Sex|Uncensored|Hardcore|Borderline H|Milf|NTR|Isekai NTR|Netori|Ntl|Incest|Threesome|Swapping|BDSM|SM/BDSM|Sm|Lolicon|Shotacon|Boys' Love|Boys’ Love|BL|Yaoi|Yaoi(BL)|Shounen Ai|Shounenai|Shonen-ai|Omegaverse|Girls' Love|GL|Yuri|Yuri (GL)|Shoujo Ai|Shoujoai|Sexual Violence|إيروتيكا|بالغ|راشد|ياوي|يوري|شونين آي"
  for (const g of strong.split('|')) assert.equal(tagVerdict(g), 'strong', g)
  for (const g of ['Ecchi', 'Ecchi 2', 'ايتشي']) assert.equal(tagVerdict(g), 'ecchi', g)
  for (const g of ['Mature', 'Mature - 2', 'ناضج', 'للكبار']) assert.equal(tagVerdict(g), 'mature', g)
})

test('ordinary genres are left alone', () => {
  const fine =
    'Manhwa Hot|Action|Romance|Drama|Shounen|Shoujo|Seinen|Josei|Harem|Reverse Harem|Gender Bender|Horror|Gore|Psychological|School Life|Magic|Villainess|Love Triangle|Isekai|Sports|Childcare|Blood|Global|Small Town|Premature Death|Essex|Assassin|Doujinshi|One Shot|Adulting Life Story|أكشن|رومانسي|مدرسي|شونين|شوجو|عنف|إعادة إحياء'
  for (const g of fine.split('|')) assert.equal(tagVerdict(g), null, g)
})

/** What each site says → is it left out? */
const judge = (
  sites: string[][],
  title = 'Hero',
  names?: NameList,
  careless: string[][] = []
): boolean => {
  const votes = noVotes()
  for (const s of sites) addVote(votes, s)
  for (const s of careless) addVote(votes, s, true)
  return isBlocked(title.toLowerCase(), title, votes, names)
}
const ok = ['Action', 'Fantasy']
const names = unpackNames(
  packNames(['hidden title', 'عنوان'], ['safe title'], ['suggestive title'])
)

test('what its sites say decides', () => {
  assert.equal(judge([]), false)
  assert.equal(judge([ok, ok]), false)
  assert.equal(judge([['Action', 'Smut']]), true)
  assert.equal(judge([ok, ok, ok, ['Adult']]), true)
  assert.equal(judge([ok, ok, ok, ['Adult'], ['Yaoi']], 'Safe Title', names), true, 'two sites')
  assert.equal(judge([ok, ok, ['Adult', 'Smut']], 'Safe Title', names), true, 'two things')
  const slip = [ok, ok, ok, ok, ['Adult']]
  assert.equal(judge(slip, 'Safe Title', names), false, 'a slip: one site, one thing')
  assert.equal(judge(slip, 'Suggestive Title', names), false)
  assert.equal(judge(slip), true, 'MangaDex does not know it')
  assert.equal(judge(slip.slice(1), 'Safe Title', names), true, 'not enough against it')
  assert.equal(judge([['Adult'], [], []], 'Safe Title', names), true, 'silence is no vote')
})

test('Ecchi and Mature', () => {
  assert.equal(judge([['Ecchi']]), true)
  assert.equal(judge([['Ecchi'], ['Ecchi'], ok], 'Suggestive Title', names), true)
  assert.equal(judge([['Ecchi'], ['Ecchi']], 'Safe Title', names), false)
  assert.equal(judge([ok, ok, ['Ecchi']]), false, 'one among three')
  // (Vagabond, Kingdom: known, violent, nothing else)
  assert.equal(judge([['Mature'], ['Mature']], 'Suggestive Title', names), false)
  assert.equal(judge([['Mature']]), true, 'nobody knows it')
})

test('careless sites are only believed when nothing else is known, or with another site', () => {
  assert.equal(judge([], 'Hero', names, [["Boys' Love", 'Smut']]), true)
  assert.equal(judge([ok], 'Hero', names, [["Boys' Love", 'Smut']]), false)
  assert.equal(judge([], 'Suggestive Title', names, [['Adult']]), false)
  assert.equal(judge([ok, ok, ['Adult']], 'Safe Title', names, [['Adult']]), true)
  assert.equal(isCareless('https://www.mangaread.org/manga/x/'), true)
  assert.equal(isCareless('https://kuramanga.com/x'), false)
  assert.equal(isCareless('https://mangaread.org.evil.example/'), false)
  assert.equal(isCareless('not an address'), false)
})

test('a name that says it itself', () => {
  assert.equal(judge([ok, ok, ok], 'Some Story (Uncensored)'), true)
  assert.equal(judge([], 'Some Story [BL]'), true)
  // names and words that only look like it
  assert.equal(judge([ok], 'Yuri and the Wolf'), false)
  assert.equal(judge([ok], 'Adult Beginner Swimmers'), false)
})

test('the name list hides what MangaDex labels, whatever the sites say', () => {
  assert.equal(judge([], 'Hidden Title', names), true)
  assert.equal(judge([ok, ok, ok], 'Hidden Title', names), true)
  assert.equal(judge([], 'عنوان', names), true)
  assert.equal(judge([], 'Other Title', names), false)
  assert.throws(() => unpackNames(new Uint8Array([0, 0, 1, 0, 1, 2])))
})
