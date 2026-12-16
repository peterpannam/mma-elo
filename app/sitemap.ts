import type { MetadataRoute } from 'next'
import { getFightersWithFights } from '@/lib/queries'

// Vercel serves a prerendered sitemap as a plain file that only changes on the
// next deploy; /api/revalidate doesn't reach it. Build it per request instead, so
// new fighters and dates show up after each weekly pipeline run.
export const dynamic = 'force-dynamic'

const BASE = 'https://mma-elo.com'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const fighters = await getFightersWithFights()

  const fighterUrls: MetadataRoute.Sitemap = fighters.map(f => ({
    url: `${BASE}/fighter/${f.slug}`,
    lastModified: f.last_fight, // a profile only changes when the fighter fights
    changeFrequency: 'weekly',
    priority: 0.7,
  }))

  // The ranking pages change whenever a new event is rated.
  const latestEvent = fighters.reduce<string | undefined>(
    (max, f) => (!max || f.last_fight > max ? f.last_fight : max),
    undefined,
  )

  return [
    { url: `${BASE}/leaderboard`, lastModified: latestEvent, changeFrequency: 'weekly', priority: 1 },
    { url: `${BASE}/latest`, lastModified: latestEvent, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${BASE}/rankings`, lastModified: latestEvent, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${BASE}/trends`, lastModified: latestEvent, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE}/fighter`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE}/about`, changeFrequency: 'monthly', priority: 0.4 },
    ...fighterUrls,
  ]
}
