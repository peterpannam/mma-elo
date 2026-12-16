import type { CurrentElo, EloHistoryWithFight, Fighter } from './types'

// Written career summary for fighter pages, plus the page's meta description.
//
// Every sentence is calculated from the database, and a sentence is dropped when
// the data can't fully support it. Nothing here is opinion, estimate or AI text.
//
// Left out on purpose: title fights. fights.is_title_fight is also true for
// Ultimate Fighter and Road to UFC tournament finals and the BMF belt, so it
// can't be described as "UFC title fights".

type Fight = NonNullable<EloHistoryWithFight['fight']>
type Result = 'win' | 'loss' | 'draw' | 'no contest' | 'overturned'
type Method = 'KO/TKO' | 'submission' | 'decision' | 'disqualification' | 'other'

interface Bout {
  entry: EloHistoryWithFight
  fight: Fight
  date: string
  event: string
  opponent: string
  result: Result
  method: Method
}

// "he" / "his" / "him", or the fighter's name where the pronoun isn't known.
interface Voice {
  name: string
  subject: string
  possessive: string
  object: string
}

export interface DivisionRank {
  weightClass: string
  rank: number
}

export interface FighterSummary {
  paragraphs: string[]
  metaDescription: string
}

// The database has every UFC event except UFC 1 (the pipeline skips it, because
// adding it now would rate 1993 fights from today's ratings). These fighters were
// on that card and fought again later, so their stored history is incomplete and
// must not be used to state a record, a debut or an only fight. If UFC 1 is ever
// loaded, the check below sees it and the full summary comes back by itself.
const UFC_1_DATE = '1993-11-12'
const UFC_1_FIGHTERS = new Set([
  'royce-gracie', 'ken-shamrock', 'patrick-smith', 'jason-delucia', 'kevin-rosier', 'trent-jenkins',
  'zane-frazier',
])

const missingUfc1 = (fighter: Fighter, bouts: Bout[]) =>
  UFC_1_FIGHTERS.has(fighter.slug) && !bouts.some(b => b.date === UFC_1_DATE)

// Not real divisions, so a rating in them says little about the fighter.
const NON_DIVISIONS = new Set(['Catch Weight', 'Open Weight', 'Unknown'])

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

const word = (n: number) => NUMBER_WORDS[n] ?? String(n)
const count = (n: number, noun: string) => `${word(n)} ${noun}${n === 1 ? '' : 's'}`
const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

// Dates are plain YYYY-MM-DD. Split them rather than using Date, which would
// shift the day in some time zones.
function formatDate(iso: string, short = false): string {
  const [y, m, d] = iso.split('-').map(Number)
  const month = MONTHS[m - 1]
  return `${d} ${short ? month.slice(0, 3) : month} ${y}`
}

const formatElo = (elo: number) => Math.round(elo).toLocaleString('en-US')

function formatHeight(cm: number): string {
  const inches = Math.round(cm / 2.54)
  return `${Math.floor(inches / 12)}'${inches % 12}"`
}
const formatReach = (cm: number) => `${Math.round(cm / 2.54)}"`
const timesInOneNight = (n: number) => `${n === 2 ? 'twice' : `${word(n)} times`} in one night`

function classifyMethod(method: string | null): Method {
  const m = (method ?? '').toLowerCase()
  if (m.includes('ko')) return 'KO/TKO'
  if (m.startsWith('sub')) return 'submission'
  if (m.startsWith('dec')) return 'decision'
  if (m.startsWith('dq') || m.startsWith('disq')) return 'disqualification'
  return 'other'
}

function classifyResult(fight: Fight, fighterId: string): Result {
  if (fight.winner_id === fighterId) return 'win'
  if (fight.winner_id !== null) return 'loss'
  // UFCStats stores no winner for draws, no contests and overturned results.
  const m = (fight.method ?? '').toLowerCase()
  if (m.startsWith('overturned')) return 'overturned'
  if (m.startsWith('could not continue') || m.includes('no contest')) return 'no contest'
  return 'draw'
}

// Oldest first. Fights on the same night (early tournaments) have no known order.
function toBouts(history: EloHistoryWithFight[], fighterId: string): Bout[] {
  const seen = new Set<string>()
  const bouts: Bout[] = []
  for (const entry of history) {
    const { fight } = entry
    if (!fight || seen.has(fight.id)) continue
    seen.add(fight.id)
    const isA = fight.fighter_a.id === fighterId
    bouts.push({
      entry,
      fight,
      date: fight.event?.date ?? entry.date,
      event: fight.event?.name ?? '',
      opponent: (isA ? fight.fighter_b : fight.fighter_a).name.trim(),
      result: classifyResult(fight, fighterId),
      method: classifyMethod(fight.method),
    })
  }
  return bouts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

// The pronoun comes from the fighter's division: women's divisions are named as
// such, and every UFC fight before UFC 157 was in the men's divisions. Anyone else
// who only fought at catch or open weight is referred to by name.
const FIRST_WOMENS_FIGHT = '2013-02-23'

function voiceFor(name: string, bouts: Bout[]): Voice {
  if (bouts.some(b => b.entry.weight_class.startsWith("Women's"))) {
    return { name, subject: 'she', possessive: 'her', object: 'her' }
  }
  if (bouts.some(b => !NON_DIVISIONS.has(b.entry.weight_class) || b.date < FIRST_WOMENS_FIGHT)) {
    return { name, subject: 'he', possessive: 'his', object: 'him' }
  }
  return { name, subject: name, possessive: `${name}'s`, object: name }
}

function methodPhrase(b: Bout): string {
  const round = b.fight.round
  // A decision always goes the distance, so its round adds nothing.
  const when = round && (b.method === 'KO/TKO' || b.method === 'submission') ? ` in round ${round}` : ''
  return b.method === 'other' ? '' : ` by ${b.method}${when}`
}

// "beat Jamahal Hill by KO/TKO in round 1"
function boutPast(b: Bout): string {
  switch (b.result) {
    case 'win': return `beat ${b.opponent}${methodPhrase(b)}`
    case 'loss': return `lost to ${b.opponent}${methodPhrase(b)}`
    case 'draw': return `fought ${b.opponent} to a draw`
    case 'no contest': return `fought ${b.opponent} to a no contest`
    case 'overturned': return `fought ${b.opponent}, with the result later overturned`
  }
}

function venue(b: Bout): string {
  return `${b.event ? `at ${b.event} ` : ''}on ${formatDate(b.date)}`
}

function recordString(bouts: Bout[]): string {
  const n = (r: Result) => bouts.filter(b => b.result === r).length
  return `${n('win')}-${n('loss')}${n('draw') > 0 ? `-${n('draw')}` : ''}`
}

// "Of his 11 wins, nine came by KO/TKO and two by decision."
function breakdownSentence(group: Bout[], v: Voice, singular: string, plural: string): string | null {
  // Only break a total down when every fight in it has a known method.
  if (group.length === 0 || group.some(b => b.method === 'other')) return null
  if (group.length === 1) return `${capitalise(v.possessive)} only ${singular} came by ${group[0].method}.`

  const order: Method[] = ['KO/TKO', 'submission', 'decision', 'disqualification']
  const parts = order
    .map(m => ({ m, n: group.filter(b => b.method === m).length }))
    .filter(({ n }) => n > 0)
  if (parts.length === 1) {
    const all = group.length === 2 ? 'Both' : `All ${word(group.length)}`
    return `${all} of ${v.possessive} ${plural} came by ${parts[0].m}.`
  }
  const [first, ...rest] = parts
  return `Of ${v.possessive} ${word(group.length)} ${plural}, ${word(first.n)} came by ${joinList([first.m, ...rest.map(({ m, n }) => `${word(n)} by ${m}`)])}.`
}

function recordSentences(bouts: Bout[], v: Voice): string[] {
  const noContests = bouts.filter(b => b.result === 'no contest').length
  const overturned = bouts.filter(b => b.result === 'overturned').length
  const extras = [
    ...(noContests ? [count(noContests, 'no contest')] : []),
    ...(overturned ? [count(overturned, 'overturned result')] : []),
  ]
  const draws = bouts.some(b => b.result === 'draw') ? ' (wins, losses, draws)' : ''
  const record = `${v.name} has a UFC record of ${recordString(bouts)}${draws}${extras.length ? `, plus ${joinList(extras)}` : ''}.`
  if (bouts.length === 1) return [record] // the timeline covers the one fight

  return [
    record,
    breakdownSentence(bouts.filter(b => b.result === 'win'), v, 'win', 'wins'),
    breakdownSentence(bouts.filter(b => b.result === 'loss'), v, 'loss', 'losses'),
  ].filter((x): x is string => x !== null)
}

function streakSentence(bouts: Bout[], v: Voice): string | null {
  const last = bouts[bouts.length - 1]
  if (last.result !== 'win' && last.result !== 'loss') return null

  let length = 0
  for (let i = bouts.length - 1; i >= 0 && bouts[i].result === last.result; i--) length++
  // One isn't a streak, and an unbroken record already says it.
  if (length < 2 || length === bouts.length) return null

  // Fights on the same night have no reliable order, so if the streak starts on
  // a night with mixed results its length is unknown.
  if (bouts[bouts.length - 1 - length].date === bouts[bouts.length - length].date) return null

  return `${capitalise(v.subject)} has ${last.result === 'win' ? 'won' : 'lost'} ${v.possessive} last ${word(length)} UFC fights.`
}

function timelineSentences(bouts: Bout[], v: Voice, complete: boolean): string[] {
  const first = bouts[0]
  const last = bouts[bouts.length - 1]

  if (complete && bouts.length === 1) {
    return [`${capitalise(v.possessive)} only UFC fight on record was ${venue(first)}, where ${v.subject} ${boutPast(first)}.`]
  }

  const sentences: string[] = []
  if (complete) {
    const debutNight = bouts.filter(b => b.date === first.date).length
    sentences.push(
      debutNight === 1
        ? `${capitalise(v.possessive)} UFC debut was ${venue(first)}, where ${v.subject} ${boutPast(first)}.`
        : `${capitalise(v.possessive)} UFC debut was ${venue(first)}, where ${v.subject} fought ${timesInOneNight(debutNight)}.`,
    )
    if (last.date === first.date) return sentences
  }

  const lastNight = bouts.filter(b => b.date === last.date).length
  sentences.push(
    lastNight === 1
      ? `In ${v.possessive} most recent UFC fight, ${v.subject} ${boutPast(last)} ${venue(last)}.`
      : `${capitalise(v.possessive)} most recent UFC appearance was ${venue(last)}, where ${v.subject} fought ${timesInOneNight(lastNight)}.`,
  )
  const streak = streakSentence(bouts, v)
  if (streak) sentences.push(streak)
  return sentences
}

function latestDivision(bouts: Bout[]): string | null {
  for (let i = bouts.length - 1; i >= 0; i--) {
    const wc = bouts[i].entry.weight_class
    if (!NON_DIVISIONS.has(wc)) return wc
  }
  return null
}

function ratingSentences(bouts: Bout[], currentElos: CurrentElo[], rank: DivisionRank | null, v: Voice): string[] {
  const division = latestDivision(bouts)
  const current = division ? currentElos.find(e => e.weight_class === division) : undefined
  if (!division || !current) return []

  const sentences: string[] = []
  const place = rank && rank.weightClass === division
    ? `, ${ordinal(rank.rank)} on the division's active leaderboard`
    : ''
  sentences.push(`${v.name}'s ${division} ELO rating is ${formatElo(current.elo)}${place}.`)

  // Ratings are separate for each division and start at 1,500, so a peak is only
  // worth stating if it was reached by winning.
  const rated = bouts.filter(b => !NON_DIVISIONS.has(b.entry.weight_class))
  const peak = rated.reduce((a, b) => (b.entry.elo_after > a.entry.elo_after ? b : a), rated[0])
  if (bouts.length > 1 && peak.result === 'win' && peak.entry.elo_after > 1500) {
    const where = peak.entry.weight_class === division ? '' : ` at ${peak.entry.weight_class}`
    const [year, month] = peak.date.split('-').map(Number)
    sentences.push(
      peak.entry.weight_class === division && peak.entry.elo_after === current.elo
        ? `That is ${v.possessive} highest rating to date.`
        : `${capitalise(v.possessive)} highest rating was ${formatElo(peak.entry.elo_after)}${where}, after beating ${peak.opponent} in ${MONTHS[month - 1]} ${year}.`,
    )
  }

  const wins = rated.filter(b => b.result === 'win')
  if (wins.length >= 2) {
    const best = wins.reduce((a, b) => (b.entry.delta > a.entry.delta ? b : a), wins[0])
    const gain = Math.round(best.entry.delta)
    const tied = wins.filter(b => Math.round(b.entry.delta) === gain).length > 1
    if (!tied && gain > 0) {
      sentences.push(`${capitalise(v.possessive)} biggest gain from one fight was ${gain} points, for beating ${best.opponent} ${best.event ? `at ${best.event}` : `on ${formatDate(best.date)}`}.`)
    }
  }
  return sentences
}

function physicalSentence(fighter: Fighter, v: Voice): string | null {
  const { height_cm: height, reach_cm: reach, date_of_birth: dob } = fighter
  const stance = fighter.stance?.trim().toLowerCase()
  const reachText = reach ? formatReach(reach) : ''
  const withParts = [
    ...(reach ? [`${reachText.startsWith('8') ? 'an' : 'a'} ${reachText} (${Math.round(reach)} cm) reach`] : []),
    ...(stance === 'orthodox' ? ['an orthodox stance'] : []),
    ...(stance === 'southpaw' ? ['a southpaw stance'] : []),
    ...(stance === 'switch' ? ['a switch stance'] : []),
  ]
  const at = height ? ` at ${formatHeight(height)} (${Math.round(height)} cm)` : ''
  if (!at && withParts.length === 0) return null
  const born = dob ? `, born ${formatDate(dob)}` : ''
  return `UFC Stats lists ${v.object}${at}${withParts.length ? ` with ${joinList(withParts)}` : ''}${born}.`
}

// Search results cut descriptions at roughly 155 characters, so add facts in
// order of usefulness and stop before that.
function buildMeta(
  name: string,
  fighter: Fighter,
  bouts: Bout[],
  currentElos: CurrentElo[],
): string {
  const last = bouts[bouts.length - 1]
  const division = latestDivision(bouts)
  const current = division ? currentElos.find(e => e.weight_class === division) : undefined
  const sameNight = bouts.filter(b => b.date === last.date).length > 1

  const complete = !missingUfc1(fighter, bouts)
  let out = complete ? `${name} UFC record: ${recordString(bouts)}.` : `${name} UFC fight log and stats.`
  const add = (s: string | null) => {
    if (s && out.length + 1 + s.length <= 155) out += ` ${s}`
  }
  if (current) add(`${division} ELO rating: ${formatElo(current.elo)}.`)
  if (!sameNight) {
    const verb = { win: 'beat', loss: 'lost to', draw: 'drew with', 'no contest': 'no contest with', overturned: 'overturned result against' }[last.result]
    add(`Last fight: ${verb} ${last.opponent}, ${formatDate(last.date, true)}.`)
  }
  if (fighter.height_cm && fighter.reach_cm) {
    add(`Height ${formatHeight(fighter.height_cm)}, reach ${formatReach(fighter.reach_cm)}.`)
  }
  if (complete) add('Full UFC fight history and rating chart.')
  return out
}

export function buildFighterSummary(
  fighter: Fighter,
  history: EloHistoryWithFight[],
  currentElos: CurrentElo[],
  rank: DivisionRank | null = null,
): FighterSummary | null {
  const bouts = toBouts(history, fighter.id)
  if (bouts.length === 0) return null

  const name = fighter.name.trim()
  const v = voiceFor(name, bouts)
  const physical = physicalSentence(fighter, v)
  const complete = !missingUfc1(fighter, bouts)
  const opening = complete
    ? recordSentences(bouts, v)
    : [`${name} fought at UFC 1: The Beginning on ${formatDate(UFC_1_DATE)}, which is not yet included in the ratings or fight log here.`]
  const paragraphs = [
    [...opening, ...timelineSentences(bouts, v, complete)].join(' '),
    [...ratingSentences(bouts, currentElos, rank, v), ...(physical ? [physical] : [])].join(' '),
  ]
    .filter(Boolean)
    .map(p => p.replace(/\.\.(?= |$)/g, '.')) // event names can end in "Jr."

  return { paragraphs, metaDescription: buildMeta(name, fighter, bouts, currentElos) }
}

// The division of the fighter's most recent fight, ignoring catch and open weight.
export function currentDivision(history: EloHistoryWithFight[], fighterId: string): string | null {
  return latestDivision(toBouts(history, fighterId))
}
