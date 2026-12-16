"""
Weekly Google Search report for mma-elo.com.

Reads Search Console performance data, finds the searches worth writing for, and
emails a summary with two CSV files attached. Run by .github/workflows/search_report.yml.

Nothing is stored: Search Console keeps its own history, so each run asks for the
last 28 days and the 28 days before that.

This repo is public, and so are its Actions logs. Never print search queries or
page-level numbers here; they go in the email only.

Local use (writes the CSVs to a folder, no email):
    GSC_SERVICE_ACCOUNT_JSON="$(cat key.json)" python seo/search_report.py --out /tmp/report

Environment:
    GSC_SERVICE_ACCOUNT_JSON   contents of the Google service account key file
    GSC_SITE_URL               optional; needed only if the account can see several sites
    NOTIFY_EMAIL_TO / NOTIFY_EMAIL_FROM / NOTIFY_EMAIL_PASSWORD   same as the tweet emails
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import re
import smtplib
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from html import escape
from pathlib import Path
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo

API = "https://www.googleapis.com/webmasters/v3/sites"
SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
DOMAIN = "mma-elo.com"
PAGE_SIZE = 25_000  # most rows the API returns per request
DATA_DELAY_DAYS = 3  # leave time for Google to finalise the figures

# A page ranking here is close enough that better content could move it.
POSITION_RANGE = (5.0, 30.0)
MIN_IMPRESSIONS = 5

# First match wins. Anything left that only contains the fighter's name is "name only".
TOPICS = [
    ("elo", r"\belo\b"),
    ("versus", r"\b(vs?|versus)\b"),
    ("next or last fight", r"\b(next|last|latest|upcoming) (fight|opponent)|fight history|\bfights\b"),
    ("record", r"\brecord\b|\b(wins|losses|knockouts|kos)\b"),
    ("height, reach, age", r"\b(height|reach|weight|age|stance|tall|old|birthday|born)\b"),
    ("ranking", r"\b(rank|ranks|ranked|ranking|rankings|rating|ratings|p4p|pound for pound)\b"),
    ("stats", r"\b(stats|statistics)\b"),
    ("title", r"\b(champ|champion|title|belt)\b"),
    ("nationality", r"\b(nationality|country|from|ethnicity)\b"),
]


# ── Search Console ────────────────────────────────────────────────────────────

def open_session(key_json: str):
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    info = json.loads(key_json)
    credentials = service_account.Credentials.from_service_account_info(info, scopes=[SCOPE])
    return AuthorizedSession(credentials)


def find_site(session, wanted: str | None) -> str:
    resp = session.get(API, timeout=30)
    resp.raise_for_status()
    sites = [
        s["siteUrl"]
        for s in resp.json().get("siteEntry", [])
        if s.get("permissionLevel") != "siteUnverifiedUser"
    ]
    if wanted:
        if wanted in sites:
            return wanted
        sys.exit("The service account has no access to the site in GSC_SITE_URL.")
    # The domain property covers every protocol and subdomain, so prefer it.
    for candidate in (f"sc-domain:{DOMAIN}", f"https://{DOMAIN}/"):
        if candidate in sites:
            return candidate
    sys.exit(
        f"The service account can't see {DOMAIN} in Search Console. Add its email address "
        "under Settings > Users and permissions, with Restricted access."
    )


def fetch(session, site: str, start: date, end: date, dimensions: list[str]) -> list[dict]:
    """All rows for a date range, each as {dimension: value, clicks, impressions, position}."""
    url = f"{API}/{quote(site, safe='')}/searchAnalytics/query"
    rows: list[dict] = []
    while True:
        resp = session.post(
            url,
            json={
                "startDate": start.isoformat(),
                "endDate": end.isoformat(),
                "dimensions": dimensions,
                "rowLimit": PAGE_SIZE,
                "startRow": len(rows),
            },
            timeout=60,
        )
        resp.raise_for_status()
        batch = resp.json().get("rows", [])
        for r in batch:
            rows.append({
                **dict(zip(dimensions, r.get("keys", []))),
                "clicks": int(r["clicks"]),
                "impressions": int(r["impressions"]),
                "position": float(r["position"]),
            })
        if len(batch) < PAGE_SIZE:
            return rows


# ── Analysis ──────────────────────────────────────────────────────────────────

def page_path(url: str) -> str:
    return urlsplit(url).path or "/"


def topic_of(query: str, path: str) -> str:
    q = query.lower()
    for topic, pattern in TOPICS:
        if re.search(pattern, q):
            return topic
    m = re.fullmatch(r"/fighter/([a-z0-9-]+)", path)
    if m:
        name = set(m.group(1).split("-"))
        words = set(re.findall(r"[a-z0-9]+", q)) - {"ufc", "mma"}
        if words and words <= name:
            return "name only"
    return "other"


def build_query_rows(rows: list[dict]) -> list[dict]:
    out = []
    for r in rows:
        path = page_path(r["page"])
        low, high = POSITION_RANGE
        out.append({
            "page": path,
            "query": r["query"],
            "topic": topic_of(r["query"], path),
            "impressions": r["impressions"],
            "clicks": r["clicks"],
            "position": round(r["position"], 1),
            "opportunity": r["impressions"] >= MIN_IMPRESSIONS and low <= r["position"] <= high,
        })
    return sorted(out, key=lambda r: (-r["impressions"], r["position"], r["page"], r["query"]))


def build_page_rows(current: list[dict], previous: list[dict], queries: list[dict]) -> list[dict]:
    before = {page_path(r["page"]): r for r in previous}
    by_page: dict[str, list[dict]] = defaultdict(list)
    for q in queries:  # already sorted by impressions
        by_page[q["page"]].append(q)

    out = []
    for r in current:
        path = page_path(r["page"])
        shown = sum(q["impressions"] for q in by_page[path])
        out.append({
            "page": path,
            "impressions": r["impressions"],
            "previous_impressions": before.get(path, {}).get("impressions", 0),
            "clicks": r["clicks"],
            "position": round(r["position"], 1),
            # Google hides rare searches, so the listed queries can add up to less.
            "impressions_with_hidden_query": max(r["impressions"] - shown, 0),
            "top_queries": "; ".join(q["query"] for q in by_page[path][:5]),
        })
    return sorted(out, key=lambda r: (-r["impressions"], r["page"]))


def topic_totals(queries: list[dict]) -> list[dict]:
    totals: dict[str, dict] = defaultdict(lambda: {"impressions": 0, "clicks": 0, "queries": set()})
    for q in queries:
        t = totals[q["topic"]]
        t["impressions"] += q["impressions"]
        t["clicks"] += q["clicks"]
        t["queries"].add(q["query"])
    return sorted(
        ({"topic": k, "searches": len(v["queries"]), "impressions": v["impressions"], "clicks": v["clicks"]}
         for k, v in totals.items()),
        key=lambda r: -r["impressions"],
    )


# ── Output ────────────────────────────────────────────────────────────────────

def to_csv(rows: list[dict], columns: list[str]) -> str:
    def safe(value):
        # Queries are typed by strangers. Stop a spreadsheet running one as a formula.
        if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
            return "'" + value
        return value

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(columns)
    writer.writerows([safe(r[c]) for c in columns] for r in rows)
    return buf.getvalue()


def html_table(rows: list[dict], columns: dict[str, str]) -> str:
    cell = "padding:4px 10px 4px 0;border-bottom:1px solid #ddd;text-align:left"
    head = "".join(f'<th style="{cell}">{escape(label)}</th>' for label in columns.values())
    body = "".join(
        "<tr>" + "".join(f'<td style="{cell}">{escape(str(r[c]))}</td>' for c in columns) + "</tr>"
        for r in rows
    )
    return f'<table style="border-collapse:collapse;font-size:13px"><tr>{head}</tr>{body}</table>'


def change(now: int, before: int) -> str:
    if before == 0:
        return f"{now:,} (0 before)"
    return f"{now:,} ({(now - before) / before:+.0%})"


def build_html(period: str, now: dict, before: dict, queries: list[dict], pages: list[dict]) -> str:
    opportunities = [q for q in queries if q["opportunity"]]
    topics = topic_totals(queries)
    parts = [
        f"<p>Google Search, {escape(period)}, compared with the same number of days before.</p>",
        "<ul>",
        f"<li>Impressions: {change(now['impressions'], before['impressions'])}</li>",
        f"<li>Clicks: {change(now['clicks'], before['clicks'])}</li>",
        f"<li>Fighter pages shown at least once: {change(now['fighter_pages'], before['fighter_pages'])}</li>",
        "</ul>",
        "<h3>What people search for</h3>",
        html_table(topics, {"topic": "Topic", "searches": "Different searches", "impressions": "Impressions", "clicks": "Clicks"})
        if topics else "<p>Google hasn't shared any searches for this period yet.</p>",
        f"<h3>Closest to page one ({len(opportunities)})</h3>",
        f"<p>Average position {POSITION_RANGE[0]:.0f} to {POSITION_RANGE[1]:.0f}, "
        f"with at least {MIN_IMPRESSIONS} impressions. Top 25 shown; the rest are in queries.csv.</p>",
        html_table(opportunities[:25], {"query": "Search", "page": "Page", "topic": "Topic",
                                        "impressions": "Impressions", "clicks": "Clicks", "position": "Position"})
        if opportunities else "<p>None yet.</p>",
        "<h3>Most-seen pages</h3>",
        html_table(pages[:15], {"page": "Page", "impressions": "Impressions",
                                "previous_impressions": "Before", "clicks": "Clicks", "position": "Position"})
        if pages else "<p>None yet.</p>",
    ]
    return "\n".join(parts)


def send_email(subject: str, html: str, attachments: dict[str, str]) -> None:
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.environ["NOTIFY_EMAIL_FROM"]
    msg["To"] = os.environ["NOTIFY_EMAIL_TO"]
    msg.set_content("This report is an HTML email. The same data is in the attached CSV files.")
    msg.add_alternative(html, subtype="html")
    for name, text in attachments.items():
        # The BOM makes Excel read accented names as UTF-8.
        msg.add_attachment(text.encode("utf-8-sig"), maintype="text", subtype="csv", filename=name)
    with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
        server.login(os.environ["NOTIFY_EMAIL_FROM"], os.environ["NOTIFY_EMAIL_PASSWORD"])
        server.send_message(msg)


def summarise(pages: list[dict]) -> dict:
    return {
        "impressions": sum(p["impressions"] for p in pages),
        "clicks": sum(p["clicks"] for p in pages),
        "fighter_pages": len({page_path(p["page"]) for p in pages if page_path(p["page"]).startswith("/fighter/")}),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=int, default=28, help="length of each period (default 28)")
    parser.add_argument("--out", type=Path, help="write the report to this folder instead of emailing it")
    args = parser.parse_args()
    if not 1 <= args.days <= 240:
        parser.error("--days must be between 1 and 240")

    session = open_session(os.environ["GSC_SERVICE_ACCOUNT_JSON"])
    site = find_site(session, os.environ.get("GSC_SITE_URL") or None)

    # Search Console days run on Pacific Time.
    end = datetime.now(ZoneInfo("America/Los_Angeles")).date() - timedelta(days=DATA_DELAY_DAYS)
    start = end - timedelta(days=args.days - 1)
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=args.days - 1)

    current_pages = fetch(session, site, start, end, ["page"])
    previous_pages = fetch(session, site, prev_start, prev_end, ["page"])
    queries = build_query_rows(fetch(session, site, start, end, ["page", "query"]))
    pages = build_page_rows(current_pages, previous_pages, queries)

    period = f"{start.isoformat()} to {end.isoformat()}"
    html = build_html(period, summarise(current_pages), summarise(previous_pages), queries, pages)
    files = {
        "queries.csv": to_csv(queries, ["page", "query", "topic", "impressions", "clicks", "position", "opportunity"]),
        "pages.csv": to_csv(pages, ["page", "impressions", "previous_impressions", "clicks", "position",
                                    "impressions_with_hidden_query", "top_queries"]),
    }

    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
        (args.out / "report.html").write_text(html, encoding="utf-8")
        for name, text in files.items():
            (args.out / name).write_text(text, encoding="utf-8-sig")
        print(f"Report for {period} written")
    else:
        send_email(f"[MMA ELO] Google Search report, {period}", html, files)
        print(f"Report for {period} emailed")


if __name__ == "__main__":
    main()
