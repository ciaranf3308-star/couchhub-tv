// Sports Corner — EPG listing vs feed kick-off: the pre-match window
// (bug 4b, 2026-11-21). A listing starting with pre-match coverage
// must match its fixture; a listing starting far before kick-off
// must not. These tests pin the shared rule in
// sports-corner-v2-hub.ts — the two call sites that still match on
// the exact kick-off minute (matchFixtureStation in football-data.ts
// and buildNextMatchRows in sports-reminder-fire.ts) must both use
// it, so station and Watch can never disagree.
import { describe, it, expect } from "vitest"
import {
  epgListingMatchesKickoff,
  SPORTS_PREMATCH_WINDOW_MS,
} from "@/scripts/lib/sports-corner-v2-hub.ts"

const KICKOFF = Date.UTC(2026, 10, 22, 16, 30, 0)
const MINUTE = 60_000

describe("epgListingMatchesKickoff — pre-match window", () => {
  it("the window is 60 minutes", () => {
    expect(SPORTS_PREMATCH_WINDOW_MS).toBe(60 * MINUTE)
  })

  it("a listing starting exactly at kick-off matches (the old behaviour)", () => {
    expect(epgListingMatchesKickoff(KICKOFF, KICKOFF)).toBe(true)
  })

  it("a listing starting 30 minutes before kick-off matches (pre-match coverage)", () => {
    expect(epgListingMatchesKickoff(KICKOFF - 30 * MINUTE, KICKOFF)).toBe(
      true,
    )
  })

  it("a listing starting 60 minutes before kick-off matches (the window edge)", () => {
    expect(epgListingMatchesKickoff(KICKOFF - 60 * MINUTE, KICKOFF)).toBe(
      true,
    )
  })

  it("a listing starting 61 minutes before kick-off does not match", () => {
    expect(epgListingMatchesKickoff(KICKOFF - 61 * MINUTE, KICKOFF)).toBe(
      false,
    )
  })

  it("a listing starting far before kick-off (an earlier programme) does not match", () => {
    expect(epgListingMatchesKickoff(KICKOFF - 3 * 60 * MINUTE, KICKOFF)).toBe(
      false,
    )
  })

  it("a listing starting after kick-off does not match", () => {
    expect(epgListingMatchesKickoff(KICKOFF + 5 * MINUTE, KICKOFF)).toBe(
      false,
    )
  })

  it("non-finite times never match", () => {
    expect(epgListingMatchesKickoff(Number.NaN, KICKOFF)).toBe(false)
    expect(epgListingMatchesKickoff(KICKOFF, Number.NaN)).toBe(false)
  })
})

describe("epgListingMatchesKickoff — containment (hub-station-fix, 2026-12-02)", () => {
  it("a long live block still running at kick-off matches (Newcastle v Man Utd, 2 Dec 2026)", () => {
    // The real listing: "Live: Premier League" 18:00–23:15 on Sky
    // Sports Premier League HD around a 20:15 kick-off. The old
    // 60-minute start rule rejected it (135-minute lead); the
    // block contains kick-off, so it IS the broadcast.
    const kickoff = Date.UTC(2026, 11, 2, 20, 15, 0)
    expect(
      epgListingMatchesKickoff(
        Date.UTC(2026, 11, 2, 18, 0, 0),
        kickoff,
        Date.UTC(2026, 11, 2, 23, 15, 0),
      ),
    ).toBe(true)
  })

  it("a listing starting exactly at kick-off and still running matches", () => {
    expect(
      epgListingMatchesKickoff(KICKOFF, KICKOFF, KICKOFF + 2 * 60 * MINUTE),
    ).toBe(true)
  })

  it("a listing that ends before kick-off does not match", () => {
    expect(
      epgListingMatchesKickoff(
        KICKOFF - 90 * MINUTE,
        KICKOFF,
        KICKOFF - 5 * MINUTE,
      ),
    ).toBe(false)
  })

  it("a listing starting after kick-off does not match — a post-kick-off airing is a repeat (23:45 replay)", () => {
    const kickoff = Date.UTC(2026, 11, 2, 20, 15, 0)
    expect(
      epgListingMatchesKickoff(
        Date.UTC(2026, 11, 2, 23, 45, 0),
        kickoff,
        Date.UTC(2026, 11, 3, 0, 15, 0),
      ),
    ).toBe(false)
  })

  it("a day-long block starting more than 6 hours before kick-off does not match", () => {
    expect(
      epgListingMatchesKickoff(
        KICKOFF - 8 * 60 * MINUTE,
        KICKOFF,
        KICKOFF + 60 * MINUTE,
      ),
    ).toBe(false)
  })

  it("a listing starting exactly 6 hours before kick-off and still running matches (the lead cap edge)", () => {
    expect(
      epgListingMatchesKickoff(
        KICKOFF - 6 * 60 * MINUTE,
        KICKOFF,
        KICKOFF + 60 * MINUTE,
      ),
    ).toBe(true)
  })

  it("a non-finite stop falls back to the 60-minute start rule", () => {
    expect(
      epgListingMatchesKickoff(KICKOFF - 30 * MINUTE, KICKOFF, Number.NaN),
    ).toBe(true)
    expect(
      epgListingMatchesKickoff(KICKOFF - 61 * MINUTE, KICKOFF, Number.NaN),
    ).toBe(false)
    // A long block with an unknown end still needs the old rule:
    // 135 minutes before kick-off, no stop, does not match.
    expect(
      epgListingMatchesKickoff(
        KICKOFF - 135 * MINUTE,
        KICKOFF,
        undefined,
      ),
    ).toBe(false)
  })
})
