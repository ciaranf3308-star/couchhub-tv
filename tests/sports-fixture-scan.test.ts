// Sports Corner (0.11.13) — fixture scan + matching. Plan §12, T1–T16.
// Pure functions + the batch loader against fixture EPG states built
// the way the real loader does (lower-cased tvg-id keys, pre-built
// nameIndex). Q4 refinement: squad-marked fixtures are CONFIRMED but
// routed to the Other Squads split, never the main list.
import { describe, it, expect, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { buildChannelNameIndex } from "@/scripts/lib/epg-data.js"
import {
  getSportsScan,
  getSportsScanRunCount,
  isNonLiveProgrammeText,
  matchUnitedFixture,
  resetSportsScanCache,
  scanSportsFixtures,
  selectNextFixture,
  splitSportsFixtures,
  sportsChannelPreferenceTier,
  sportsFixtureLiveBadge,
  type SportsFixture,
  type SportsScanChannel,
} from "@/scripts/lib/sports-fixture-scan.ts"

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0)
const HOUR = 3_600_000

function programme(startMs: number, stopMs: number, title: string, desc = "") {
  return { start: startMs, stop: stopMs, title, desc }
}

function epgState(
  entries: Array<{ id: string; name: string; programmes: unknown[] }>,
  fetchedAt: number | null = NOW,
) {
  const programmes = new Map<string, unknown[]>()
  const channelNames = new Map<string, string>()
  for (const entry of entries) {
    programmes.set(entry.id.toLowerCase(), entry.programmes)
    channelNames.set(entry.id.toLowerCase(), entry.name)
  }
  return {
    programmes,
    channelNames,
    nameIndex: buildChannelNameIndex(channelNames),
    fetchedAt,
  }
}

function channel(
  id: number,
  name: string,
  tvgId: string,
  extra: Partial<SportsScanChannel> = {},
): SportsScanChannel {
  return { id, name, tvgId, category: "Sports", ...extra }
}

describe("matchUnitedFixture — confirmed fixtures (T1, T2, T12)", () => {
  it("T1: Manchester United v Sunderland → CONFIRMED, teams verbatim", () => {
    const match = matchUnitedFixture(
      "Manchester United v Sunderland",
      "Sky Sports Main Event",
      "Sports",
    )
    expect(match).not.toBeNull()
    expect(match!.tier).toBe("confirmed")
    expect(match!.squad).toBe("first-team")
    expect(match!.classification.teams).toEqual([
      "Manchester United",
      "Sunderland",
    ])
    expect(match!.classification.sport).toBe("football")
    expect(match!.classification.kind).toBe("fixture")
  })

  it("T2: Man Utd alias + either side → CONFIRMED", () => {
    expect(
      matchUnitedFixture("Man Utd vs Liverpool", "", "")?.tier,
    ).toBe("confirmed")
    expect(
      matchUnitedFixture("Arsenal v Man Utd", "", "")?.tier,
    ).toBe("confirmed")
    expect(
      matchUnitedFixture("Manchester Utd v Chelsea", "", "")?.tier,
    ).toBe("confirmed")
    expect(matchUnitedFixture("Man Utd @ Fulham", "", "")?.tier).toBe(
      "confirmed",
    )
    expect(
      matchUnitedFixture("Galatasaray v Man Utd", "", "")?.tier,
    ).toBe("confirmed")
  })

  it("T2: alias forms stay verbatim, never expanded", () => {
    const match = matchUnitedFixture("Man Utd vs Liverpool", "", "")
    expect(match!.classification.teams).toEqual(["Man Utd", "Liverpool"])
    expect(JSON.stringify(match)).not.toContain("Manchester United")
  })

  // T12 OVERTURNED (feed-first rebuild, 0.11.26): a fixture-shaped
  // highlights / build-up programme is a RECORDED programme, not a
  // CONFIRMED fixture. It used to pin highlights as CONFIRMED,
  // which is how a replay of the 4 Oct 2025 Sunderland win became
  // the hub's "next match" on 22 Nov 2026. The programme still
  // matches (its sides are known — the badge and the programme-type
  // label need it), but its tier says recorded, so the split puts
  // it in no fixture list and selectNextFixture never picks it.
  // A plain fixture-shaped title with no non-live marker is still
  // CONFIRMED.
  it("T12 (overturned): fixture-shaped highlights/build-up → RECORDED, never a fixture", () => {
    expect(
      matchUnitedFixture(
        "Manchester United v Sunderland: Highlights",
        "",
        "",
      )?.tier,
    ).toBe("recorded")
    expect(
      matchUnitedFixture("Man Utd v Chelsea: Build-Up", "", "")?.tier,
    ).toBe("recorded")
    expect(
      matchUnitedFixture("Manchester United v Sunderland", "", "")?.tier,
    ).toBe("confirmed")
  })

  it("competition comes only from a matched indicator", () => {
    const withIndicator = matchUnitedFixture(
      "Premier League: Man Utd v Chelsea",
      "",
      "",
    )
    expect(withIndicator!.classification.competition).toBe("Premier League")
    const bare = matchUnitedFixture("Man Utd v Chelsea", "", "")
    expect(bare!.classification.competition).toBeUndefined()
  })

  it("leading-prefix form: competition kept, sides parsed from the fixture part", () => {
    const match = matchUnitedFixture("Premier League: Man Utd v Chelsea", "", "")
    expect(match?.tier).toBe("confirmed")
    expect(match!.classification.teams).toEqual(["Man Utd", "Chelsea"])
    expect(match!.classification.competition).toBe("Premier League")
  })

  it("Women's Super League titles are football, never labelled rugby's Super League", () => {
    const match = matchUnitedFixture(
      "Man Utd v Chelsea: Women's Super League",
      "",
      "",
    )
    expect(match?.tier).toBe("confirmed")
    expect(match?.squad).toBe("other-squad")
    expect(match!.classification.competition).toBeUndefined()
  })
})

describe("matchUnitedFixture — ambiguous bare United (T3, T4, T5)", () => {
  it("T3: United v Sunderland + Premier League indicator → POSSIBLE", () => {
    const match = matchUnitedFixture(
      "United v Sunderland: Premier League",
      "Generic Channel",
      "Entertainment",
    )
    expect(match).not.toBeNull()
    expect(match!.tier).toBe("possible")
    expect(match!.classification.teams).toEqual(["United", "Sunderland"])
  })

  it("T3: United v Sunderland on a sports channel → POSSIBLE (corroboration b)", () => {
    const match = matchUnitedFixture(
      "United v Sunderland",
      "Sky Sports Main Event",
      "Entertainment",
    )
    expect(match?.tier).toBe("possible")
  })

  it("T4: United v Sunderland, no corroboration → excluded", () => {
    expect(
      matchUnitedFixture("United v Sunderland", "Generic Channel", "Movies"),
    ).toBeNull()
  })

  it("T4: bare United vs an unknown club, sports channel → excluded (rule 1)", () => {
    expect(
      matchUnitedFixture("United v Unknowntown Rovers", "Sky Sports", "Sports"),
    ).toBeNull()
  })

  it("T5: Newcastle United v Leeds United → excluded", () => {
    expect(
      matchUnitedFixture("Newcastle United v Leeds United", "Sky Sports", "Sports"),
    ).toBeNull()
  })
})

describe("matchUnitedFixture — kind/sport guards (T6, T9, T10, T13)", () => {
  it("T6: magazine/review/talk shows → excluded (kind gate)", () => {
    expect(matchUnitedFixture("The United Stand", "", "")).toBeNull()
    expect(matchUnitedFixture("Match of the Day", "BBC One", "")).toBeNull()
    expect(
      matchUnitedFixture("Manchester United: Season Review", "", ""),
    ).toBeNull()
  })

  it("T9: rugby fixture with a United side → excluded (sport guard)", () => {
    expect(
      matchUnitedFixture(
        "Leinster v Munster: United Rugby Championship",
        "",
        "",
      ),
    ).toBeNull()
  })

  it("T10: Kramer vs Kramer → excluded", () => {
    expect(matchUnitedFixture("Kramer vs Kramer", "", "")).toBeNull()
  })

  it("T13: a film on a sports channel → excluded", () => {
    expect(
      matchUnitedFixture("The Godfather", "Sky Sports", "Sports"),
    ).toBeNull()
  })
})

describe("matchUnitedFixture — squads (T7, T8, Q4 refinement)", () => {
  it("T7: Manchester United Women → CONFIRMED, other-squad split, verbatim", () => {
    const match = matchUnitedFixture(
      "Manchester United Women v Chelsea Women",
      "",
      "",
    )
    expect(match?.tier).toBe("confirmed")
    expect(match?.squad).toBe("other-squad")
    expect(match!.classification.teams).toEqual([
      "Manchester United Women",
      "Chelsea Women",
    ])
  })

  it("T8: Man Utd U21 → CONFIRMED, other-squad split", () => {
    const match = matchUnitedFixture("Man Utd U21 v Man City U21", "", "")
    expect(match?.tier).toBe("confirmed")
    expect(match?.squad).toBe("other-squad")
  })

  it("academy/youth markers route to other-squad", () => {
    expect(
      matchUnitedFixture("Man Utd Academy v Liverpool Academy", "", "")?.squad,
    ).toBe("other-squad")
    expect(
      matchUnitedFixture("Manchester United U18 v Everton U18", "", "")?.squad,
    ).toBe("other-squad")
  })

  it("a squad marker in the title segment routes to other-squad", () => {
    expect(
      matchUnitedFixture("Man Utd v Chelsea: Women's Super League", "", "")
        ?.squad,
    ).toBe("other-squad")
  })

  it("first-team fixtures carry no squad marker", () => {
    expect(
      matchUnitedFixture("Manchester United v Sunderland", "", "")?.squad,
    ).toBe("first-team")
  })
})

describe("scanSportsFixtures — grouping + scan shape (T11)", () => {
  const start = NOW + 2 * HOUR

  it("T11: same fixture, same start, 3 channels → ONE row + Also on", () => {
    const state = epgState([
      {
        id: "sky-main",
        name: "Sky Sports Main Event",
        programmes: [programme(start, start + 2 * HOUR, "Man Utd v Sunderland")],
      },
      {
        id: "sky-pl",
        name: "Sky Sports Premier League",
        programmes: [programme(start, start + 2 * HOUR, "Man Utd v Sunderland")],
      },
      {
        id: "mutv",
        name: "MUTV",
        programmes: [programme(start, start + 2 * HOUR, "Man Utd v Sunderland")],
      },
    ])
    const channels = [
      channel(1, "Sky Sports Main Event", "sky-main"),
      channel(2, "Sky Sports Premier League", "sky-pl"),
      channel(3, "MUTV", "mutv"),
    ]
    const result = scanSportsFixtures(channels, state, {}, "pl1", NOW)
    expect(result.fixtures).toHaveLength(1)
    const fixture = result.fixtures[0]!
    expect(fixture.channelName).toBe("Sky Sports Main Event")
    expect(fixture.alsoOn).toHaveLength(2)
    expect(fixture.alsoOn.map((c) => c.channelName).sort()).toEqual([
      "MUTV",
      "Sky Sports Premier League",
    ])
    expect(result.mappedChannelCount).toBe(3)
    expect(result.channelCount).toBe(3)
  })

  it("T11: different start times → separate rows", () => {
    const state = epgState([
      {
        id: "sky-main",
        name: "Sky Sports Main Event",
        programmes: [programme(start, start + 2 * HOUR, "Man Utd v Sunderland")],
      },
      {
        id: "sky-pl",
        name: "Sky Sports Premier League",
        programmes: [
          programme(start + HOUR, start + 3 * HOUR, "Man Utd v Sunderland"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        channel(1, "Sky Sports Main Event", "sky-main"),
        channel(2, "Sky Sports Premier League", "sky-pl"),
      ],
      state,
      {},
      "pl1",
      NOW,
    )
    expect(result.fixtures).toHaveLength(2)
  })

  it("alias-form simulcasts group: Man Utd + Manchester United → ONE row", () => {
    const state = epgState([
      {
        id: "ch-a",
        name: "Channel A",
        programmes: [
          programme(start, start + 2 * HOUR, "Man Utd v Sunderland"),
        ],
      },
      {
        id: "ch-b",
        name: "Channel B",
        programmes: [
          programme(
            start,
            start + 2 * HOUR,
            "Manchester United v Sunderland",
          ),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [channel(1, "Channel A", "ch-a"), channel(2, "Channel B", "ch-b")],
      state,
      {},
      "pl1",
      NOW,
    )
    expect(result.fixtures).toHaveLength(1)
    // First in catalogue order is primary; its verbatim title stands.
    expect(result.fixtures[0]!.title).toBe("Man Utd v Sunderland")
    expect(result.fixtures[0]!.alsoOn).toHaveLength(1)
  })

  it("a bare-United listing never merges into a confirmed row", () => {
    const state = epgState([
      {
        id: "ch-a",
        name: "Channel A",
        programmes: [
          programme(start, start + 2 * HOUR, "United v Sunderland"),
        ],
      },
      {
        id: "ch-b",
        name: "Channel B",
        programmes: [
          programme(start, start + 2 * HOUR, "Man Utd v Sunderland"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        channel(1, "Channel A", "ch-a", { category: "Sports" }),
        channel(2, "Channel B", "ch-b", { category: "Sports" }),
      ],
      state,
      {},
      "pl1",
      NOW,
    )
    // Two rows: the ambiguous listing stays flagged in Possible
    // Matches instead of silently joining the confirmed row.
    expect(result.fixtures).toHaveLength(2)
    expect(result.fixtures.map((f) => f.tier).sort()).toEqual([
      "confirmed",
      "possible",
    ])
  })

  it("squad fixtures never group with first-team fixtures", () => {
    const state = epgState([
      {
        id: "ch-a",
        name: "Channel A",
        programmes: [
          programme(start, start + 2 * HOUR, "Man Utd v Chelsea"),
        ],
      },
      {
        id: "ch-b",
        name: "Channel B",
        programmes: [
          programme(
            start,
            start + 2 * HOUR,
            "Manchester United Women v Chelsea Women",
          ),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [channel(1, "Channel A", "ch-a"), channel(2, "Channel B", "ch-b")],
      state,
      {},
      "pl1",
      NOW,
    )
    expect(result.fixtures).toHaveLength(2)
  })

  it("empty state → no fixtures, honest counts", () => {
    const result = scanSportsFixtures(
      [channel(1, "BBC One", "bbc-one")],
      null,
      {},
      "pl1",
      NOW,
    )
    expect(result.fixtures).toEqual([])
    expect(result.mappedChannelCount).toBe(0)
    expect(result.channelCount).toBe(1)
    expect(result.epgFetchedAt).toBeNull()
  })

  it("non-fixture programmes never reach the result", () => {
    const state = epgState([
      {
        id: "bbc-one",
        name: "BBC One",
        programmes: [
          programme(NOW, NOW + HOUR, "Match of the Day"),
          programme(NOW + HOUR, NOW + 2 * HOUR, "The Godfather"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [channel(1, "BBC One", "bbc-one")],
      state,
      {},
      "pl1",
      NOW,
    )
    expect(result.fixtures).toEqual([])
  })
})

describe("splitSportsFixtures + selectNextFixture", () => {
  function scanFor(
    entries: Array<{ id: string; name: string; programmes: unknown[] }>,
  ) {
    const channels = entries.map((entry, i) =>
      channel(i + 1, entry.name, entry.id),
    )
    return scanSportsFixtures(channels, epgState(entries), {}, "pl1", NOW)
  }

  it("splits upcoming / possible / other-squads / recent; hero never possible", () => {
    const result = scanFor([
      {
        id: "sky",
        name: "Sky Sports",
        programmes: [
          programme(NOW + 2 * HOUR, NOW + 4 * HOUR, "Man Utd v Sunderland"),
          programme(NOW - 3 * HOUR, NOW - HOUR, "Liverpool v Man Utd"),
          programme(
            NOW + 5 * HOUR,
            NOW + 7 * HOUR,
            "United v Chelsea: Premier League",
          ),
          programme(
            NOW + 6 * HOUR,
            NOW + 8 * HOUR,
            "Manchester United Women v Arsenal Women",
          ),
        ],
      },
    ])
    const split = splitSportsFixtures(result.fixtures, NOW)
    expect(split.upcoming.map((f) => f.title)).toEqual([
      "Man Utd v Sunderland",
    ])
    expect(split.possible.map((f) => f.title)).toEqual([
      "United v Chelsea: Premier League",
    ])
    expect(split.otherSquadsUpcoming.map((f) => f.title)).toEqual([
      "Manchester United Women v Arsenal Women",
    ])
    expect(split.recent.map((f) => f.title)).toEqual(["Liverpool v Man Utd"])
    const hero = selectNextFixture(result.fixtures, NOW)
    expect(hero?.title).toBe("Man Utd v Sunderland")
  })

  it("a live fixture beats an upcoming one for the hero", () => {
    const result = scanFor([
      {
        id: "sky",
        name: "Sky Sports",
        programmes: [
          programme(NOW + 2 * HOUR, NOW + 4 * HOUR, "Man Utd v Sunderland"),
          programme(NOW - HOUR, NOW + HOUR, "Man Utd v Fulham"),
        ],
      },
    ])
    expect(selectNextFixture(result.fixtures, NOW)?.title).toBe(
      "Man Utd v Fulham",
    )
  })

  it("no confirmed first-team upcoming/live fixture → no hero", () => {
    const result = scanFor([
      {
        id: "sky",
        name: "Sky Sports",
        programmes: [
          programme(
            NOW + 2 * HOUR,
            NOW + 4 * HOUR,
            "United v Chelsea: Premier League",
          ),
        ],
      },
    ])
    expect(selectNextFixture(result.fixtures, NOW)).toBeNull()
  })

  it("possible-tier past fixtures appear in no section", () => {
    const result = scanFor([
      {
        id: "sky",
        name: "Sky Sports",
        programmes: [
          programme(
            NOW - 3 * HOUR,
            NOW - HOUR,
            "United v Chelsea: Premier League",
          ),
        ],
      },
    ])
    const split = splitSportsFixtures(result.fixtures, NOW)
    expect(split.upcoming).toEqual([])
    expect(split.possible).toEqual([])
    expect(split.recent).toEqual([])
    expect(split.otherSquadsUpcoming).toEqual([])
    expect(split.otherSquadsRecent).toEqual([])
  })
})

describe("recorded programmes are never fixtures (feed-first, 0.11.26)", () => {
  function scanFor(
    entries: Array<{ id: string; name: string; programmes: unknown[] }>,
  ) {
    const channels = entries.map((entry, i) =>
      channel(i + 1, entry.name, entry.id),
    )
    return scanSportsFixtures(channels, epgState(entries), {}, "pl1", NOW)
  }

  it("a replay/classic/highlights programme is recorded in the scan but in no split list", () => {
    const result = scanFor([
      {
        id: "mutv",
        name: "MUTV",
        programmes: [
          programme(
            NOW + 2 * HOUR,
            NOW + 4 * HOUR,
            "Manchester United v Sunderland",
            "Full match replay: Manchester United 2-0 Sunderland, 4 October 2025.",
          ),
          programme(
            NOW + 5 * HOUR,
            NOW + 5 * HOUR + 30 * 60_000,
            "Manchester United v Sunderland: Highlights",
          ),
          programme(
            NOW + 6 * HOUR,
            NOW + 8 * HOUR,
            "Football Classics",
            "Manchester United v Sunderland, 4 October 2025.",
          ),
        ],
      },
    ])
    // All three still scan — the badge and the station lookup need
    // them — but none is a fixture.
    expect(result.fixtures).toHaveLength(3)
    expect(result.fixtures.map((f) => f.tier)).toEqual([
      "recorded",
      "recorded",
      "recorded",
    ])
    const split = splitSportsFixtures(result.fixtures, NOW)
    expect(split.upcoming).toEqual([])
    expect(split.possible).toEqual([])
    expect(split.recent).toEqual([])
    expect(split.otherSquadsUpcoming).toEqual([])
    expect(split.otherSquadsRecent).toEqual([])
    expect(selectNextFixture(result.fixtures, NOW)).toBeNull()
  })

  it("a replay that already aired never lands in Recent", () => {
    const result = scanFor([
      {
        id: "mutv",
        name: "MUTV",
        programmes: [
          programme(
            NOW - 3 * HOUR,
            NOW - HOUR,
            "Manchester United v Sunderland",
            "Full match replay: Manchester United 2-0 Sunderland, 4 October 2025.",
          ),
          programme(
            NOW - 5 * HOUR,
            NOW - 3 * HOUR,
            "Liverpool v Man Utd",
          ),
        ],
      },
    ])
    const split = splitSportsFixtures(result.fixtures, NOW)
    // Only the live broadcast that actually happened is Recent.
    expect(split.recent.map((f) => f.title)).toEqual(["Liverpool v Man Utd"])
  })

  it("a recorded programme with uncertain teams never lands in Possible", () => {
    const result = scanFor([
      {
        id: "mutv",
        name: "MUTV",
        programmes: [
          programme(
            NOW + 2 * HOUR,
            NOW + 4 * HOUR,
            "United v Sunderland: Highlights",
          ),
        ],
      },
    ])
    expect(result.fixtures).toHaveLength(1)
    expect(result.fixtures[0]!.tier).toBe("recorded")
    expect(splitSportsFixtures(result.fixtures, NOW).possible).toEqual([])
  })

  it("a build-up slot never feeds the hero, even when it is the only upcoming row", () => {
    const result = scanFor([
      {
        id: "sky",
        name: "Sky Sports",
        programmes: [
          programme(
            NOW + HOUR,
            NOW + 2 * HOUR,
            "Man Utd v Chelsea: Build-Up",
          ),
        ],
      },
    ])
    expect(result.fixtures).toHaveLength(1)
    expect(result.fixtures[0]!.tier).toBe("recorded")
    expect(selectNextFixture(result.fixtures, NOW)).toBeNull()
    expect(splitSportsFixtures(result.fixtures, NOW).upcoming).toEqual([])
  })

  it("a live row and a recorded row with the same teams and start never group", () => {
    const start = NOW + 2 * HOUR
    const result = scanFor([
      {
        id: "sky",
        name: "Sky Sports Main Event",
        programmes: [
          programme(start, start + 2 * HOUR, "Man Utd v Sunderland"),
        ],
      },
      {
        id: "mutv",
        name: "MUTV",
        programmes: [
          programme(
            start,
            start + 2 * HOUR,
            "Man Utd v Sunderland: Full Match Replay",
          ),
        ],
      },
    ])
    // Two rows: the live broadcast, and the replay beside it — the
    // replay must never fold into the live row's "Also on".
    expect(result.fixtures).toHaveLength(2)
    const live = result.fixtures.find((f) => f.tier === "confirmed")!
    const recorded = result.fixtures.find((f) => f.tier === "recorded")!
    expect(live.channelName).toBe("Sky Sports Main Event")
    expect(live.alsoOn).toEqual([])
    expect(recorded.channelName).toBe("MUTV")
  })

  it("isNonLiveProgrammeText is the one rule the matcher and the badge share", () => {
    // The badge already knew; the matcher now asks the same
    // question. A plain fixture title is live; any marker word in
    // the title or the description makes the programme recorded.
    expect(isNonLiveProgrammeText("Man Utd v Sunderland")).toBe(false)
    expect(
      isNonLiveProgrammeText("Man Utd v Sunderland: Highlights"),
    ).toBe(true)
    expect(
      isNonLiveProgrammeText(
        "Manchester United v Sunderland",
        "Full match replay: Manchester United 2-0 Sunderland.",
      ),
    ).toBe(true)
    expect(isNonLiveProgrammeText("Football Classics")).toBe(true)
    expect(
      isNonLiveProgrammeText("Man Utd v Chelsea: Build-Up"),
    ).toBe(true)
  })
})

describe("batch-loader discipline (T14)", () => {
  it("T14: the scan module uses the batch loader and never per-channel resolution", () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(
      join(here, "..", "src", "scripts", "lib", "sports-fixture-scan.ts"),
      "utf8",
    )
    expect(source).toContain("loadGuideProgrammes(")
    // The per-channel resolution function must not appear anywhere in
    // this module — not even in a comment — so the freeze shape
    // cannot creep back in unnoticed.
    expect(source).not.toContain("resolveTvgId")
    expect(source).not.toContain("epg-data.js")
  })
})

describe("memoisation (T16)", () => {
  beforeEach(() => {
    resetSportsScanCache()
  })

  it("T16: same revision re-render does not re-scan; new revision does", () => {
    const state = epgState([
      {
        id: "sky",
        name: "Sky Sports",
        programmes: [
          programme(NOW, NOW + HOUR, "Man Utd v Sunderland"),
        ],
      },
    ])
    const channels = [channel(1, "Sky Sports", "sky")]
    const before = getSportsScanRunCount()
    const first = getSportsScan(channels, state, {}, "pl1", NOW)
    const second = getSportsScan(channels, state, {}, "pl1", NOW)
    expect(second).toBe(first)
    expect(getSportsScanRunCount()).toBe(before + 1)
    const refreshed = epgState(
      [
        {
          id: "sky",
          name: "Sky Sports",
          programmes: [
            programme(NOW, NOW + HOUR, "Man Utd v Sunderland"),
          ],
        },
      ],
      NOW + 1000,
    )
    getSportsScan(channels, refreshed, {}, "pl1", NOW)
    expect(getSportsScanRunCount()).toBe(before + 2)
  })
})

describe("synthetic 15,319-channel scan (T15)", () => {
  it(
    "T15: scan completes on a 15,319-channel EPG; time is reported",
    () => {
      const CHANNELS = 15_319
      const PER_CHANNEL = 60
      const entries: Array<{ id: string; name: string; programmes: unknown[] }> =
        []
      const channels: SportsScanChannel[] = []
      for (let i = 0; i < CHANNELS; i++) {
        const programmes: unknown[] = []
        for (let j = 0; j < PER_CHANNEL; j++) {
          const start = NOW - 7 * 24 * HOUR + j * 3 * HOUR
          programmes.push(
            programme(start, start + 2 * HOUR, `Programme ${i}-${j}`),
          )
        }
        // Plant one real fixture in the middle of the catalogue.
        if (i === 7000) {
          programmes.push(
            programme(
              NOW + 2 * HOUR,
              NOW + 4 * HOUR,
              "Manchester United v Sunderland",
            ),
          )
        }
        entries.push({ id: `ch-${i}`, name: `Channel ${i}`, programmes })
        channels.push(channel(i + 1, `Channel ${i}`, `ch-${i}`))
      }
      const state = epgState(entries)
      const started = Date.now()
      const result = scanSportsFixtures(channels, state, {}, "pl1", NOW)
      const elapsedMs = Date.now() - started
      // The number is the evidence — reported, not asserted against
      // a brittle threshold (sandbox CPU is throttled).
      console.info(
        `[sports-scan T15] 15,319 channels x ${PER_CHANNEL} programmes scanned in ${elapsedMs}ms, ${result.fixtures.length} fixture(s) found`,
      )
      expect(result.fixtures).toHaveLength(1)
      expect(result.fixtures[0]!.title).toBe(
        "Manchester United v Sunderland",
      )
      expect(result.channelCount).toBe(CHANNELS)
    },
    120_000,
  )
})

describe("matchUnitedFixture — description matching (bug 3, 2026-11-21)", () => {
  // Feed-first (0.11.26): "Football Classics" carries a non-live
  // marker in its title, so every programme below is a RECORDED
  // programme, not a fixture — the fixture is still recovered from
  // the description (teams, squad, competition all apply), it just
  // never counts as a next match. These tests used to pin
  // CONFIRMED/POSSIBLE for the same inputs; the tier is what changed.
  it("generic title + fixture in the description → RECORDED, teams from the description", () => {
    const match = matchUnitedFixture(
      "Football Classics",
      "Sky Sports Premier League",
      "Sports",
      "Manchester United v Arsenal, Premier League, 1999.",
    )
    expect(match).not.toBeNull()
    expect(match!.tier).toBe("recorded")
    expect(match!.squad).toBe("first-team")
    expect(match!.classification.teams).toEqual([
      "Manchester United",
      "Arsenal",
    ])
  })

  it("generic title + United as the away side in the description → RECORDED", () => {
    const match = matchUnitedFixture(
      "Football Classics",
      "Sky Sports Premier League",
      "Sports",
      "A classic from 1999: Arsenal v Manchester United at Highbury.",
    )
    expect(match?.tier).toBe("recorded")
    expect(match!.classification.teams).toEqual([
      "Arsenal",
      "Manchester United",
    ])
  })

  it("generic title + description naming United without a fixture → RECORDED (the title names a classic)", () => {
    const match = matchUnitedFixture(
      "Football Classics",
      "Sky Sports Premier League",
      "Sports",
      "A look back at Manchester United's treble-winning season.",
    )
    expect(match).not.toBeNull()
    expect(match!.tier).toBe("recorded")
    expect(match!.classification.teams?.[0]).toBe("Manchester United")
  })

  it("description with no United → not found", () => {
    expect(
      matchUnitedFixture(
        "Football Classics",
        "Sky Sports Premier League",
        "Sports",
        "A look back at Arsenal's Invincibles season.",
      ),
    ).toBeNull()
  })

  it("description naming a different United → not found", () => {
    expect(
      matchUnitedFixture(
        "Football Classics",
        "Sky Sports Premier League",
        "Sports",
        "Leeds United's promotion season, game by game.",
      ),
    ).toBeNull()
    expect(
      matchUnitedFixture(
        "Football Classics",
        "Sky Sports Premier League",
        "Sports",
        "Kramer vs Kramer: a film about a custody battle.",
      ),
    ).toBeNull()
  })

  it("bare United fixture in the description + sports channel → RECORDED (the title names a classic)", () => {
    const match = matchUnitedFixture(
      "Football Classics",
      "Sky Sports Main Event",
      "Sports",
      "United v Sunderland from 1999.",
    )
    expect(match?.tier).toBe("recorded")
    expect(match!.classification.teams).toEqual(["United", "Sunderland"])
  })

  it("a title that IS another fixture is never re-labelled by its description", () => {
    expect(
      matchUnitedFixture(
        "Arsenal v Chelsea",
        "Sky Sports Main Event",
        "Sports",
        "Followed by Manchester United v Liverpool later today.",
      ),
    ).toBeNull()
  })

  it("a title match wins — the description is never mined for a fixture, but its marker still marks the programme recorded", () => {
    // The teams come from the title, never the description — that
    // is what this test pins. The tier is recorded because the
    // description ("a documentary about something else") carries a
    // non-live marker, and the marker rule reads title + description
    // (the same signal the ON NOW badge uses): a programme
    // described as a documentary is not the live match, even when
    // its title is fixture-shaped.
    const match = matchUnitedFixture(
      "Man Utd v Liverpool",
      "",
      "",
      "A documentary about something else entirely.",
    )
    expect(match?.tier).toBe("recorded")
    expect(match!.classification.teams).toEqual(["Man Utd", "Liverpool"])
  })

  it("women's fixture in the description → RECORDED, other-squad", () => {
    const match = matchUnitedFixture(
      "Football Classics",
      "Sky Sports Premier League",
      "Sports",
      "Manchester United Women v Arsenal Women, 2023.",
    )
    expect(match?.tier).toBe("recorded")
    expect(match?.squad).toBe("other-squad")
  })

  it("scan: a description-matched programme reaches the result with its description kept — as a recorded programme", () => {
    const start = NOW + 2 * HOUR
    const state = epgState([
      {
        id: "sky-pl",
        name: "Sky Sports Premier League",
        programmes: [
          programme(
            start,
            start + 2 * HOUR,
            "Football Classics",
            "Manchester United v Arsenal, Premier League, 1999.",
          ),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [channel(1, "Sky Sports Premier League", "sky-pl")],
      state,
      {},
      "pl1",
      NOW,
    )
    expect(result.fixtures).toHaveLength(1)
    const fixture = result.fixtures[0]!
    expect(fixture.title).toBe("Football Classics")
    expect(fixture.teams).toEqual(["Manchester United", "Arsenal"])
    expect(fixture.tier).toBe("recorded")
    expect(fixture.desc).toBe(
      "Manchester United v Arsenal, Premier League, 1999.",
    )
  })

  it("2 Dec 2026: 'Live: Premier League' + teams only in the description → POSSIBLE (Newcastle v Man Utd)", () => {
    // The real Sky listing for Newcastle v Man Utd (kick-off
    // 20:15): one 18:00–23:15 block titled "Live: Premier
    // League", the teams named only in the description, no
    // "v"/"vs" separator anywhere. The title path finds nothing;
    // the description mention recovers the fixture as POSSIBLE —
    // which is enough for a station match (the feed owns the
    // fixture; the scan only supplies the station).
    const match = matchUnitedFixture(
      "Live: Premier League",
      "Sky Sports Premier League HD",
      "Sports",
      "Mauricio Pochettino's Manchester United make a midweek trip to Tyneside following Sunday's miserable defeat, facing Newcastle.",
    )
    expect(match).not.toBeNull()
    expect(match!.tier).toBe("possible")
    expect(match!.squad).toBe("first-team")
    expect(match!.classification.teams).toEqual([
      "Manchester United",
      "Newcastle",
    ])
  })

  it("2 Dec 2026: the 23:45 replay has no marker word, so it is POSSIBLE too — the hub drops it by kick-off, not by tier", () => {
    // The replay listing ("Premier League", 23:45–00:15) names
    // both clubs in its description with no replay/highlights
    // marker, so the classifier cannot mark it recorded. It must
    // never become a station or a Possible fixture — that is the
    // hub's post-kick-off rule (dropPostKickoffPossibleRows),
    // pinned here so a future marker change cannot silently
    // re-admit it as a fixture.
    const match = matchUnitedFixture(
      "Premier League",
      "Sky Sports Premier League HD",
      "Sports",
      "Newcastle United play host to Manchester United at St James' Park in the Premier League.",
    )
    expect(match).not.toBeNull()
    expect(match!.tier).toBe("possible")
    expect(match!.classification.teams).toEqual([
      "Manchester United",
      "Newcastle United",
    ])
  })

  it("scan: the 2 Dec 18:00 live block reaches the result as a POSSIBLE row with its stop time", () => {
    const nowMs = Date.UTC(2026, 11, 2, 20, 11, 0)
    const start = Date.UTC(2026, 11, 2, 18, 0, 0)
    const stop = Date.UTC(2026, 11, 2, 23, 15, 0)
    const state = epgState(
      [
        {
          id: "sky-pl-hd",
          name: "Sky Sports Premier League HD",
          programmes: [
            programme(
              start,
              stop,
              "Live: Premier League",
              "Mauricio Pochettino's Manchester United make a midweek trip to Tyneside following Sunday's miserable defeat, facing Newcastle.",
            ),
          ],
        },
      ],
      nowMs,
    )
    const result = scanSportsFixtures(
      [channel(101, "Sky Sports Premier League HD", "sky-pl-hd")],
      state,
      {},
      "pl1",
      nowMs,
    )
    expect(result.fixtures).toHaveLength(1)
    const fixture = result.fixtures[0]!
    expect(fixture.tier).toBe("possible")
    expect(fixture.teams).toEqual(["Manchester United", "Newcastle"])
    expect(fixture.channelName).toBe("Sky Sports Premier League HD")
    expect(fixture.startMs).toBe(start)
    expect(fixture.stopMs).toBe(stop)
  })
})

describe("sportsFixtureLiveBadge — ON NOW vs LIVE (bug 4a, 2026-11-21)", () => {
  function badgeFixture(
    overrides: Partial<SportsFixture> & { title: string },
  ): SportsFixture {
    return {
      id: `1:${overrides.startMs ?? NOW - HOUR}:${overrides.title}`,
      teams: ["Man Utd", "Sunderland"],
      startMs: NOW - HOUR,
      stopMs: NOW + HOUR,
      channelId: 101,
      channelName: "Sky Sports Main Event",
      channelLogo: null,
      channelCategory: "Sports",
      alsoOn: [],
      tier: "confirmed",
      squad: "first-team",
      catchupAction: "none",
      channelCatchup: {},
      ...overrides,
    }
  }

  it("live match on now → LIVE", () => {
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({ title: "Man Utd v Sunderland" }),
        NOW,
      ),
    ).toBe("LIVE")
  })

  it("classic on now → ON NOW", () => {
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({ title: "Football Classics: Man Utd v Sunderland" }),
        NOW,
      ),
    ).toBe("ON NOW")
  })

  it("replay on now → ON NOW", () => {
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({ title: "Man Utd v Sunderland: Full Match Replay" }),
        NOW,
      ),
    ).toBe("ON NOW")
  })

  it("highlights on now → ON NOW, including a highlights marker in the description", () => {
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({ title: "Man Utd v Sunderland: Highlights" }),
        NOW,
      ),
    ).toBe("ON NOW")
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({
          title: "Man Utd v Sunderland",
          desc: "Extended highlights of the match.",
        }),
        NOW,
      ),
    ).toBe("ON NOW")
  })

  it("pre-match build-up on now → ON NOW, not LIVE", () => {
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({ title: "Man Utd v Chelsea: Build-Up" }),
        NOW,
      ),
    ).toBe("ON NOW")
  })

  it("upcoming and past fixtures carry no badge", () => {
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({
          title: "Man Utd v Sunderland",
          startMs: NOW + 2 * HOUR,
          stopMs: NOW + 4 * HOUR,
        }),
        NOW,
      ),
    ).toBeNull()
    expect(
      sportsFixtureLiveBadge(
        badgeFixture({
          title: "Man Utd v Sunderland",
          startMs: NOW - 3 * HOUR,
          stopMs: NOW - HOUR,
        }),
        NOW,
      ),
    ).toBeNull()
  })
})

describe("station preference (fix-3, 2026-11-22) — Stan Sport must never beat Sky", () => {
  // Liverpool v Man Utd, Sun 22 Nov 2026, 16:30 kick-off — the live
  // incident: the hub routed to Stan Sport (first in catalogue
  // order) instead of Sky Sports Main Event 4K, and Stan Sport
  // did not load.
  const KICKOFF = Date.UTC(2026, 10, 22, 16, 30, 0)
  const NOW_LIVERPOOL = Date.UTC(2026, 10, 22, 15, 0, 0)

  it("sportsChannelPreferenceTier ranks UK/Irish rights holders above international feeds", () => {
    expect(sportsChannelPreferenceTier("Sky Sports Main Event 4K")).toBe(0)
    expect(sportsChannelPreferenceTier("Sky Sports Main Event")).toBe(0)
    expect(sportsChannelPreferenceTier("Sky Sports Premier League")).toBe(0)
    expect(sportsChannelPreferenceTier("Sky Sports Football")).toBe(0)
    expect(sportsChannelPreferenceTier("TNT Sports 1")).toBe(1)
    expect(sportsChannelPreferenceTier("Premier Sports 1")).toBe(1)
    expect(sportsChannelPreferenceTier("BBC One")).toBe(1)
    expect(sportsChannelPreferenceTier("RTÉ Two")).toBe(1)
    expect(sportsChannelPreferenceTier("Virgin Media One")).toBe(1)
    expect(sportsChannelPreferenceTier("Sky Sports Arena")).toBe(2)
    expect(sportsChannelPreferenceTier("MUTV")).toBe(2)
    expect(sportsChannelPreferenceTier("Stan Sport")).toBe(3)
    expect(sportsChannelPreferenceTier("beIN Sports")).toBe(3)
    expect(sportsChannelPreferenceTier("ESPN")).toBe(3)
    expect(sportsChannelPreferenceTier("")).toBe(3)
  })

  it("preference order: Sky Sports Main Event 4K beats Stan Sport even when Stan Sport is first in catalogue order", () => {
    const state = epgState([
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "sky-main-4k",
        name: "Sky Sports Main Event 4K",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "sky-pl",
        name: "Sky Sports Premier League",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        channel(1, "Stan Sport", "stan"),
        channel(2, "Sky Sports Main Event 4K", "sky-main-4k"),
        channel(3, "Sky Sports Premier League", "sky-pl"),
      ],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    expect(result.fixtures).toHaveLength(1)
    const fixture = result.fixtures[0]!
    expect(fixture.channelName).toBe("Sky Sports Main Event 4K")
    expect(fixture.channelId).toBe(2)
    // Multi-station display: every carrier is shown, ranked.
    expect(fixture.alsoOn.map((c) => c.channelName)).toEqual([
      "Sky Sports Premier League",
      "Stan Sport",
    ])
  })

  it("catalogue order still decides within a tier", () => {
    const state = epgState([
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "bein",
        name: "beIN Sports",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [channel(1, "Stan Sport", "stan"), channel(2, "beIN Sports", "bein")],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    expect(result.fixtures).toHaveLength(1)
    expect(result.fixtures[0]!.channelName).toBe("Stan Sport")
    expect(result.fixtures[0]!.alsoOn.map((c) => c.channelName)).toEqual([
      "beIN Sports",
    ])
  })

  it("dead-channel-never-primary: a carrier with an explicitly blank stream URL never leads while a playable carrier exists", () => {
    const state = epgState([
      {
        id: "sky-main",
        name: "Sky Sports Main Event",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        // Tier 0 but no stream to play: blank url on the row.
        channel(1, "Sky Sports Main Event", "sky-main", { url: "" }),
        channel(2, "Stan Sport", "stan"),
      ],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    expect(result.fixtures).toHaveLength(1)
    expect(result.fixtures[0]!.channelName).toBe("Stan Sport")
    expect(result.fixtures[0]!.alsoOn.map((c) => c.channelName)).toEqual([
      "Sky Sports Main Event",
    ])
  })

  it("dead-channel-never-primary: an Xtream-style row with NO url field is playable, not demoted", () => {
    const state = epgState([
      {
        id: "sky-main",
        name: "Sky Sports Main Event",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        // No url key at all: Xtream rows carry none (built at tune
        // time) — absence must not read as dead.
        channel(1, "Sky Sports Main Event", "sky-main"),
        channel(2, "Stan Sport", "stan"),
      ],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    expect(result.fixtures[0]!.channelName).toBe("Sky Sports Main Event")
  })

  it("all carriers unplayable: the fixture still shows (never hidden), best-ranked first", () => {
    const state = epgState([
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "sky-main",
        name: "Sky Sports Main Event",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        channel(1, "Stan Sport", "stan", { url: "" }),
        channel(2, "Sky Sports Main Event", "sky-main", { url: "   " }),
      ],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    expect(result.fixtures).toHaveLength(1)
    expect(result.fixtures[0]!.channelName).toBe("Sky Sports Main Event")
  })

  it("hero tie-break: same fixture listed twice, earlier-starting Stan Sport build-up loses to Sky at kick-off", () => {
    const state = epgState([
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(
            KICKOFF - HOUR,
            KICKOFF + HOUR,
            "Liverpool v Man Utd",
          ),
        ],
      },
      {
        id: "sky-main-4k",
        name: "Sky Sports Main Event 4K",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        channel(1, "Stan Sport", "stan"),
        channel(2, "Sky Sports Main Event 4K", "sky-main-4k"),
      ],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    // Different starts → two rows; the hero must still be Sky.
    expect(result.fixtures).toHaveLength(2)
    const hero = selectNextFixture(result.fixtures, NOW_LIVERPOOL)
    expect(hero).not.toBeNull()
    expect(hero!.channelName).toBe("Sky Sports Main Event 4K")
  })

  it("hero tie-break does not disturb different fixtures: earliest live fixture still wins", () => {
    const state = epgState([
      {
        id: "stan",
        name: "Stan Sport",
        programmes: [
          programme(KICKOFF, KICKOFF + 2 * HOUR, "Liverpool v Man Utd"),
        ],
      },
      {
        id: "sky-main",
        name: "Sky Sports Main Event",
        programmes: [
          programme(
            KICKOFF + 2 * HOUR,
            KICKOFF + 4 * HOUR,
            "Man Utd v Brentford",
          ),
        ],
      },
    ])
    const result = scanSportsFixtures(
      [
        channel(1, "Stan Sport", "stan"),
        channel(2, "Sky Sports Main Event", "sky-main"),
      ],
      state,
      {},
      "pl1",
      NOW_LIVERPOOL,
    )
    expect(result.fixtures).toHaveLength(2)
    const hero = selectNextFixture(result.fixtures, NOW_LIVERPOOL)
    expect(hero!.title).toBe("Liverpool v Man Utd")
  })
})
