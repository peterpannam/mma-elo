# UFC ELO Ratings

A web application that tracks ELO ratings for UFC fighters over time.

ELO scores are calculated after each event by a Python pipeline and stored as an append-only history in Supabase. The Next.js frontend reads that history to render leaderboards, fighter profiles, divisional comparisons, and more.

Shout out to NBAtrev for creating the scraper and engine and for giving me the idea for this project https://github.com/NBAtrev/UFC-Elo-Engine/blob/main/ufcstatswebscraper.py

## Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (TypeScript, App Router) |
| Styling | Tailwind CSS |
| Database | Supabase (PostgreSQL) |
| ELO pipeline | Python |
| Automation | GitHub Actions (weekly cron) |

## Getting started

### Prerequisites

- Node.js 18+
- A [Supabase](https://supabase.com) project with the schema applied (see below)

### 1. Install dependencies

```bash
npm install
```

## Project structure

```
app/                  Next.js App Router pages and layouts
lib/supabase.ts       Supabase client (anon key, read-only)
supabase/
  schema.sql          Full database schema — run once on a new project
  seed.sql            Sample data for local validation — never run on production
```

## ELO pipeline

The Python pipeline lives in `pipeline/` (not yet committed). It scrapes fight results via `ufcscraper`, calculates ELO using a standard K-factor formula, and INSERTs rows into `elo_history`. It runs weekly via GitHub Actions.

Fighter ELO carries over when they change weight class — it is never reset.

## Fighter summaries

`lib/fighterSummary.ts` writes the text on each fighter page and its meta description. Every sentence is calculated from the database, and is left out if the data can't support it.

## Search report

`.github/workflows/search_report.yml` emails a weekly Google Search report: what people search for, and which pages are close to page one. To turn it on:

1. In [Google Cloud](https://console.cloud.google.com), create a project and enable the **Google Search Console API**.
2. Create a service account in that project (it needs no roles) and add a JSON key to it.
3. In Search Console, go to **Settings > Users and permissions** and add the service account's email address with **Restricted** access.
4. In GitHub, go to **Settings > Secrets and variables > Actions** and add a secret called `GSC_SERVICE_ACCOUNT_JSON` containing the whole key file. Then delete the downloaded file.
5. Run the **Search Report** workflow to check the email arrives.

It reuses the `NOTIFY_EMAIL_*` secrets from the tweet emails.

## Key commands

```bash
npm run dev          # Start dev server
npm run build        # Production build
npm run type-check   # TypeScript check
```
