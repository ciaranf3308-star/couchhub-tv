// Sports Corner v2 — Phase 2 hub helpers (pure; plan §4.1 + §4.2).
//
// Table + Next Matches presentation logic for the hub and the
// Followed entry card. No DOM, no fetch, no storage — the feed
// client (football-data.ts) owns fetching/caching, and the page
// modules own rendering. Every value here traces to the feed or the
// EPG; nothing is invented.
//
// Team logos/crests are NEVER rendered from the feed (provider
// terms §9.2) — the parsers already drop them, and nothing in this
// module carries one. Short display names below are plain text.

import {
  normaliseTeamName,
  type FeedFixture,
  type FeedFixturesResult,
  type LeagueTable,
  type LeagueTableEntry,
  type LeagueTableResult,
} from "./football-data.ts"

/** "18th · 8 pts" — the entry-card table line (plan §4.2). */
export function ordinal(position: number): string {
  const mod100 = position % 100
  if (mod100 >= 11 && mod100 <= 13) return `${position}th`
  switch (position % 10) {
    case 1:
      return `${position}st`
    case 2:
      return `${position}nd`
    case 3:
      return `${position}rd`
    default:
      return `${position}th`
  }
}

/** The Manchester United row of a league table, or null. */
export function findUnitedTableEntry(
  table: LeagueTable,
): LeagueTableEntry | null {
  return (
    table.entries.find(
      (entry) => normaliseTeamName(entry.team) === "manchester united",
    ) ?? null
  )
}

/**
 * Mini-table rows (default): United + 3 above + 3 below, by
 * position. `expanded` returns the full table, position-sorted.
 * When United has no row (defensive — the feed always carries one),
 * the full table is returned so the section never renders empty.
 */
export function selectTableRows(
  table: LeagueTable,
  expanded: boolean,
): LeagueTableEntry[] {
  const sorted = [...table.entries].sort((a, b) => a.position - b.position)
  if (expanded) return sorted
  const united = findUnitedTableEntry(table)
  if (!united) return sorted
  return sorted.filter(
    (entry) =>
      entry.position >= united.position - 3 &&
      entry.position <= united.position + 3,
  )
}

/** "Table as of 16 Nov 2026" — from the table's fetch timestamp. */
export function formatTableAsOf(table: LeagueTable): string | null {
  const ms = Date.parse(table.asOf)
  if (!Number.isFinite(ms)) return null
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Dublin",
  }).format(new Date(ms))
  return `Table as of ${date}`
}

/** "18th · 8 pts" — position + points for the entry card. */
export function formatPositionPoints(entry: LeagueTableEntry): string {
  return `${ordinal(entry.position)} · ${entry.points} pts`
}

/**
 * Short display names for feed team names ("Manchester United FC"
 * → "Man Utd", "Sporting Clube de Portugal" → "Sporting CP").
 * Keyed on the normalised name; anything unknown keeps its written
 * name minus a trailing FC/AFC — never a guessed nickname.
 */
const SHORT_TEAM_NAMES: Record<string, string> = {
  "manchester united": "Man Utd",
  "sporting cp": "Sporting CP",
  liverpool: "Liverpool",
  brentford: "Brentford",
  "newcastle united": "Newcastle",
  "coventry city": "Coventry",
}

export function shortTeamName(name: string): string {
  const key = normaliseTeamName(name)
  if (SHORT_TEAM_NAMES[key]) return SHORT_TEAM_NAMES[key]
  return (name || "").trim().replace(/\s+(fc|afc)$/i, "")
}

/** "Liverpool v Man Utd" — home v away, short names. */
export function formatFeedFixtureTitle(fixture: FeedFixture): string {
  return `${shortTeamName(fixture.home)} v ${shortTeamName(fixture.away)}`
}

/**
 * "Sun 22 Nov 16:30" — Europe/Dublin, 24-hour clock. The feed
 * carries absolute UTC times, so the zone is fixed here (not the
 * viewer's locale default) and the output is deterministic.
 */
export function formatFeedFixtureDateTime(startMs: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Europe/Dublin",
  }).formatToParts(new Date(startMs))
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? ""
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("hour")}:${get("minute")}`
}

// ── EPG ↔ feed kick-off matching: containment, not start-proximity ──

/**
 * How early an EPG listing may start and still be the broadcast of
 * a feed fixture: 60 minutes before kick-off.
 *
 * Two uses, both still 60 minutes: the on-TV-now pre-match window
 * (a fixture counts as "on TV now" only inside the hour before
 * kick-off — followed-sports-page.ts) and the fallback below for
 * listings with no stop time. The live-broadcast match itself is
 * containment now (see epgListingMatchesKickoff): a listing
 * starting more than an hour before kick-off is a different
 * programme ONLY when it has already ended — a 5-hour live block
 * still running at kick-off IS the broadcast.
 *
 * This is the shared rule for the two call sites that match a
 * fixture to its listing — matchFixtureStation() in
 * football-data.ts (station) and buildNextMatchRows() in
 * sports-reminder-fire.ts (Watch target) — which must both use it
 * (and both pass the listing stop) so station and Watch can never
 * disagree about which listing a match belongs to. (Neither file
 * is owned by this change; the helper + tests land here so the
 * swap is a one-line call each.)
 */
export const SPORTS_PREMATCH_WINDOW_MS = 60 * 60_000

/**
 * How far before kick-off a listing may start and still contain
 * the broadcast (hub-station-fix, 2026-12-02): 6 hours. Sky's
 * live blocks run 5+ hours (2 Dec 2026: "Live: Premier League"
 * 18:00–23:15 around a 20:15 kick-off), so the old 60-minute cap
 * rejected the real broadcast; a day-long block is still not a
 * broadcast listing, so the lead stays bounded.
 */
export const SPORTS_LISTING_MAX_LEAD_MS = 6 * 60 * 60_000

/** True when an EPG listing starting at `listingStartMs` is the
 *  broadcast of a fixture kicking off at `kickoffMs`.
 *
 * With a stop time (the normal case — the EPG always carries one):
 * containment — the listing starts at or before kick-off, is
 * still running at kick-off, and starts no more than
 * SPORTS_LISTING_MAX_LEAD_MS before it. A 5-hour live block
 * starting at 18:00 matches a 20:15 kick-off; a replay starting
 * after kick-off never matches, because it starts too late to
 * contain it — a post-kick-off airing is a repeat, even without
 * a replay/highlights marker word (hub-station-fix, 2026-12-02).
 *
 * Without a stop time (legacy callers, listings without an end):
 * the old 60-minute start rule — it starts at kick-off, or up to
 * SPORTS_PREMATCH_WINDOW_MS before it. */
export function epgListingMatchesKickoff(
  listingStartMs: number,
  kickoffMs: number,
  listingStopMs?: number,
): boolean {
  if (!Number.isFinite(listingStartMs) || !Number.isFinite(kickoffMs)) {
    return false
  }
  if (Number.isFinite(listingStopMs)) {
    const leadMs = kickoffMs - listingStartMs
    return (
      leadMs >= 0 &&
      leadMs <= SPORTS_LISTING_MAX_LEAD_MS &&
      kickoffMs <= (listingStopMs as number)
    )
  }
  const leadMs = kickoffMs - listingStartMs
  return leadMs >= 0 && leadMs <= SPORTS_PREMATCH_WINDOW_MS
}

// ── Entry-card feed data (plan §4.2) ────────────────────────────

export interface SportsEntryCardFeed {
  /** "18th · 8 pts", or null when the table is unavailable. */
  tableLine: string | null
  /** Next upcoming feed fixture, or null when the feed has none. */
  nextFeedFixture: FeedFixture | null
}

/**
 * Reduce the two feed results to what the entry card shows. Only
 * ok/stale results with data contribute — a no-key/error result
 * yields nulls, never invented lines, and the card falls back to
 * its EPG-only copy.
 */
export function buildSportsEntryCardFeed(
  tableResult: LeagueTableResult | null,
  fixturesResult: FeedFixturesResult | null,
  nowMs: number,
): SportsEntryCardFeed {
  let tableLine: string | null = null
  if (
    tableResult?.table &&
    (tableResult.status === "ok" || tableResult.status === "stale")
  ) {
    const united = findUnitedTableEntry(tableResult.table)
    if (united) tableLine = formatPositionPoints(united)
  }
  let nextFeedFixture: FeedFixture | null = null
  if (
    fixturesResult?.fixtures &&
    (fixturesResult.status === "ok" || fixturesResult.status === "stale")
  ) {
    nextFeedFixture =
      fixturesResult.fixtures.find((fixture) => fixture.startMs > nowMs) ??
      null
  }
  return { tableLine, nextFeedFixture }
}
