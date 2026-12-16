import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import Link from 'next/link'
import { getActiveDivisionRank, getFighterBySlug, getFighterCurrentElos, getFighterHistory, getFighterP4P } from '@/lib/queries'
import { buildFighterSummary, currentDivision } from '@/lib/fighterSummary'
import { Kicker, Delta, MethodBadge, WEIGHT_CLASS_ABBR, FormDots, HairlineRule } from '@/components/almanac/Atoms'
import LineChart from '@/components/almanac/LineChart'
import type { ChartSeries } from '@/components/almanac/LineChart'
import { DIVISION_COLORS } from '@/components/almanac/Atoms'

// Data only changes when the weekly pipeline runs, and the pipeline calls
// /api/revalidate afterwards — so a long fallback keeps ISR writes low.
// Fighter pages are ~120 KB; hourly regeneration across thousands of
// fighters (driven by crawler traffic) blew through the ISR write quota.
export const revalidate = 604800 // 7 days

// Empty list = render each fighter on first request, then cache. Prerendering
// every fighter at build time wrote ~1,000 pages to the ISR cache per deploy.
export async function generateStaticParams() {
  return []
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const fighter = await getFighterBySlug(slug)
  if (!fighter) return { title: 'Fighter Not Found' }

  // UFCStats lists fighters who never fought in the UFC. Their profile has no
  // rating, chart or fight log, so keep it reachable but out of search indexes.
  const history = await getFighterHistory(fighter.id)
  if (history.length === 0) {
    return {
      title: fighter.name,
      description: `${fighter.name} has no UFC fights on record.`,
      robots: { index: false, follow: true },
    }
  }

  const title = `${fighter.name} UFC Record, Stats & ELO Rating`
  const summary = buildFighterSummary(fighter, history, await getFighterCurrentElos(fighter.id))
  const description =
    summary?.metaDescription ?? `${fighter.name} UFC ELO rating, career fight log, and historical ELO chart.`
  return {
    title,
    description,
    alternates: { canonical: `https://mma-elo.com/fighter/${slug}` },
    openGraph: { title: `${title} — The ELO Almanac`, description },
    twitter: { card: 'summary_large_image', title: `${title} — The ELO Almanac`, description },
  }
}

export default async function FighterProfilePage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params

  const fighter = await getFighterBySlug(slug)
  if (!fighter) {
    // Migration 013 moved some fighters from "name-2" to "name". Send old links
    // to the unsuffixed profile if there is one.
    const base = slug.match(/^(.+)-\d+$/)?.[1]
    if (base && (await getFighterBySlug(base))) permanentRedirect(`/fighter/${base}`)
    notFound()
  }

  const [currentElos, history, p4p] = await Promise.all([
    getFighterCurrentElos(fighter.id),
    getFighterHistory(fighter.id),
    getFighterP4P(fighter.id),
  ])

  const division = currentDivision(history, fighter.id)
  const rank = division ? await getActiveDivisionRank(fighter.id, division) : null
  const summary = buildFighterSummary(
    fighter,
    history,
    currentElos,
    division && rank ? { weightClass: division, rank } : null,
  )

  // Build chart series: one line per weight class
  const byWc: Record<string, typeof history> = {}
  for (const entry of history) {
    if (!byWc[entry.weight_class]) byWc[entry.weight_class] = []
    byWc[entry.weight_class].push(entry)
  }

  const chartSeries: ChartSeries[] = Object.entries(byWc).map(([wc, entries]) => ({
    id: wc,
    name: WEIGHT_CLASS_ABBR[wc] ?? wc,
    color: DIVISION_COLORS[wc] ?? '#7a7065',
    points: [...entries]
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .map(e => ({
        x: new Date(e.date).getTime(),
        y: e.elo_after,
        label: `${e.date}: ${Math.round(e.elo_after)} (${e.delta > 0 ? '+' : ''}${Math.round(e.delta)})`,
      })),
  }))

  const p4pPoints = history
    .filter(e => e.p4p_elo_after != null)
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map(e => ({
      x: new Date(e.date).getTime(),
      y: e.p4p_elo_after as number,
      label: `${e.date}: P4P ${Math.round(e.p4p_elo_after as number)} (${(e.p4p_delta ?? 0) > 0 ? '+' : ''}${Math.round(e.p4p_delta ?? 0)})`,
    }))

  if (p4pPoints.length > 0) {
    chartSeries.push({ id: 'p4p', name: 'P4P', color: '#5c7ba8', points: p4pPoints })
  }

  const last5Deltas = history.slice(0, 5).map(e => e.delta)

  // Fight record from history (deduplicated by fight_id)
  const seenFights = new Set<string>()
  let wins = 0, losses = 0, ncs = 0
  for (const e of history) {
    if (!e.fight || seenFights.has(e.fight.id)) continue
    seenFights.add(e.fight.id)
    if (e.fight.winner_id === fighter.id) wins++
    else if (e.fight.winner_id !== null) losses++
    else ncs++
  }

  // Age from DOB
  const age = fighter.date_of_birth
    ? (() => {
        const [y, m, d] = fighter.date_of_birth!.split('-').map(Number)
        const today = new Date()
        let a = today.getFullYear() - y
        if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) a--
        return a
      })()
    : null

  // Height / reach formatters (imperial + metric)
  const fmtHeight = (cm: number) => {
    const totalIn = cm / 2.54
    const ft = Math.floor(totalIn / 12)
    const inch = Math.round(totalIn % 12)
    return `${ft}'${inch}" (${Math.round(cm)} cm)`
  }
  const fmtReach = (cm: number) => `${Math.round(cm / 2.54)}" (${Math.round(cm)} cm)`

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name: fighter.name,
    url: `https://mma-elo.com/fighter/${fighter.slug}`,
    ...(fighter.nationality && { nationality: fighter.nationality }),
    ...(fighter.date_of_birth && { birthDate: fighter.date_of_birth }),
    sport: 'Mixed Martial Arts',
    memberOf: { '@type': 'SportsOrganization', name: 'UFC' },
  }

  return (
    <div>
      {history.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      )}
      <div className="mb-8">
        <Kicker>Fighter Profile</Kicker>
        <h1
          style={{ fontFamily: 'var(--font-playfair)' }}
          className="text-4xl font-black text-ink leading-tight mt-0.5"
        >
          {fighter.name}
        </h1>

        {/* Physical stats row */}
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
          {[
            seenFights.size > 0 && `${wins}-${losses}${ncs > 0 ? `-${ncs}` : ''} (UFC)`,
            age !== null && `Age ${age}`,
            fighter.height_cm && fmtHeight(fighter.height_cm),
            fighter.reach_cm && `Reach ${fmtReach(fighter.reach_cm)}`,
            fighter.stance,
            fighter.nationality,
          ].filter(Boolean).map((val, i) => (
            <span key={i} className="font-mono text-xs text-muted">{val as string}</span>
          ))}
        </div>

        {(currentElos.length > 0 || p4p) && (
          <div className="flex flex-wrap gap-3 mt-4">
            {p4p && (
              <div className="border border-[#5c7ba8] rounded-sm px-3 py-2 bg-surface">
                <p className="font-mono text-[10px] tracking-widest uppercase" style={{ color: '#5c7ba8' }}>
                  P4P
                </p>
                <p className="font-mono text-lg font-semibold text-ink leading-tight">
                  {Math.round(p4p.elo)}
                </p>
                <Delta value={p4p.delta} />
              </div>
            )}
            {currentElos.map(e => (
              <div key={e.weight_class} className="border border-rule rounded-sm px-3 py-2 bg-surface">
                <p className="font-mono text-[10px] tracking-widest uppercase text-muted">
                  {WEIGHT_CLASS_ABBR[e.weight_class] ?? e.weight_class}
                </p>
                <p className="font-mono text-lg font-semibold text-ink leading-tight">
                  {Math.round(e.elo)}
                </p>
                <Delta value={e.delta} />
              </div>
            ))}
          </div>
        )}

        {last5Deltas.length > 0 && (
          <div className="mt-4 flex items-center gap-2">
            <span className="font-mono text-[10px] tracking-widest uppercase text-muted">
              Last {last5Deltas.length}
            </span>
            <FormDots deltas={last5Deltas} />
          </div>
        )}
      </div>

      <HairlineRule className="mb-8" />

      {summary && (
        <section className="mb-10 max-w-2xl">
          <h2 className="font-mono text-[10px] tracking-widest uppercase text-muted mb-3">
            {fighter.name} UFC record and stats
          </h2>
          {summary.paragraphs.map(text => (
            <p key={text} className="font-sans text-sm text-ink leading-relaxed mb-3">
              {text}
            </p>
          ))}
        </section>
      )}

      {chartSeries.length > 0 && (
        <div className="mb-10">
          <h2 className="font-mono text-[10px] tracking-widest uppercase text-muted mb-3">ELO History</h2>
          <LineChart series={chartSeries} height={280} />
        </div>
      )}

      <HairlineRule className="mb-8" />

      <div className="space-y-10">
        <h2 className="font-mono text-[10px] tracking-widest uppercase text-muted">
          Fight Log ({history.length} fights)
        </h2>
        {history.length === 0 && (
          <p className="font-mono text-xs text-muted">
            No UFC fights on record, so there is no ELO rating for this fighter.
          </p>
        )}
        {Object.entries(byWc)
          .sort(([, a], [, b]) => {
            const latestA = Math.max(...a.map(e => new Date(e.date).getTime()))
            const latestB = Math.max(...b.map(e => new Date(e.date).getTime()))
            return latestB - latestA
          })
          .map(([wc, entries]) => {
            const sorted = [...entries].sort((a, b) => (a.date < b.date ? 1 : -1))
            return (
              <div key={wc}>
                <p className="font-mono text-xs font-semibold text-ink mb-3">
                  {WEIGHT_CLASS_ABBR[wc] ?? wc}
                  <span className="font-normal text-muted ml-2">({sorted.length} fights)</span>
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="border-b-2 border-ink">
                        <th className="pb-2 text-left font-mono text-[10px] tracking-widest uppercase text-muted">Date</th>
                        <th className="pb-2 text-left font-mono text-[10px] tracking-widest uppercase text-muted pl-3">Event</th>
                        <th className="pb-2 text-left font-mono text-[10px] tracking-widest uppercase text-muted pl-3">Opponent</th>
                        <th className="pb-2 text-right font-mono text-[10px] tracking-widest uppercase text-muted pl-3">Result</th>
                        <th className="pb-2 text-right font-mono text-[10px] tracking-widest uppercase text-muted pl-3">Method</th>
                        <th className="pb-2 text-right font-mono text-[10px] tracking-widest uppercase text-muted pl-3">ELO before → after</th>
                        <th className="pb-2 text-right font-mono text-[10px] tracking-widest uppercase text-muted pl-3">Δ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map(entry => {
                        const fight = entry.fight
                        if (!fight) return null

                        const isA = fight.fighter_a.id === fighter.id
                        const opponent = isA ? fight.fighter_b : fight.fighter_a
                        const won = fight.winner_id === fighter.id
                        const nc = fight.winner_id === null

                        return (
                          <tr key={entry.id} className="border-b border-rule hover:bg-surface transition-colors">
                            <td className="py-2.5 font-mono text-xs text-muted whitespace-nowrap">
                              {fight.event?.date ?? entry.date}
                            </td>
                            <td className="py-2.5 pl-3 font-mono text-xs text-muted max-w-40 truncate">
                              {fight.event?.name ?? '—'}
                            </td>
                            <td className="py-2.5 pl-3">
                              <Link
                                href={`/fighter/${opponent.slug}`}
                                className="font-sans font-semibold text-ink hover:text-accent transition-colors text-sm"
                              >
                                {opponent.name}
                              </Link>
                            </td>
                            <td className="py-2.5 pl-3 text-right">
                              <span
                                className="font-mono text-xs font-semibold"
                                style={{ color: nc ? '#7a7065' : won ? '#2f6b3a' : '#a82e1c' }}
                              >
                                {nc ? 'NC' : won ? 'W' : 'L'}
                              </span>
                            </td>
                            <td className="py-2.5 pl-3 text-right">
                              <MethodBadge method={fight.method} />
                              {fight.round && (
                                <span className="font-mono text-[10px] text-muted ml-1">R{fight.round}</span>
                              )}
                            </td>
                            <td className="py-2.5 pl-3 text-right font-mono text-xs text-ink whitespace-nowrap">
                              <span className="text-muted">{Math.round(entry.elo_before)}</span>
                              <span className="text-muted mx-1">→</span>
                              <b>{Math.round(entry.elo_after)}</b>
                            </td>
                            <td className="py-2.5 pl-3 text-right">
                              <Delta value={entry.delta} />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })}
      </div>
    </div>
  )
}
