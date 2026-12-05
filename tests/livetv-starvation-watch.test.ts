import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "node:fs"
import {
  STARVATION_TICK_MS,
  STARVATION_WINDOW_MS,
  STARVATION_SUSTAINED_PLAY_MS,
  createLiveStarvationWatch,
  type StarvationSample,
} from "@/scripts/lib/livetv-starvation-watch"

// Live TV mid-playback starvation watch (0.11.29, Dec 2026).
//
// The reported defect: a Live TV tune that gets first data but then
// starves in bursts — ~2s of picture, ~3s of spinner, forever, on
// every channel. Every pre-existing guard falls through it: the
// stall sentinel needs 30s of continuous stall, the progress watch
// needs a frozen playhead, the dead-video/dead-audio watchdogs
// re-arm on every `playing` with a fresh baseline, and the absolute
// start timeout only covers tune → first data. This module watches
// the one signal none of those observe — the play/stall duty cycle —
// and fires when no sustained stretch of playback is reached inside
// the observation window. The caller routes the first episode
// through the existing stall-retune budget and escalates the second
// to giveUpOnPlayback(), so the loop ends on the failure panel with
// a retry action instead of spinning forever.
//
// The watch is pure and tested here with fake timers and a fake
// video state; the wiring into the player module (which cannot be
// imported in node) is pinned by source assertions, the same pattern
// as tests/livetv-start-timeout.test.ts.

function healthySample(currentTime: number): StarvationSample {
  return { paused: false, ended: false, seeking: false, currentTime, readyState: 4 }
}

function stalledSample(currentTime: number): StarvationSample {
  return { paused: false, ended: false, seeking: false, currentTime, readyState: 2 }
}

describe("createLiveStarvationWatch", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("fires after one window of the reported loop (2s picture, 3s stall)", () => {
    const onStarved = vi.fn()
    let t = 0
    let playing = true
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => {
        // Alternate ~2s of advancing picture with ~3s of frozen stall.
        const sample = playing ? healthySample(t) : stalledSample(t)
        if (playing) t += STARVATION_TICK_MS / 1000
        playing = !playing
        return sample
      },
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS - STARVATION_TICK_MS)
    expect(onStarved).not.toHaveBeenCalled()
    // The window closes on the next tick after it elapses.
    vi.advanceTimersByTime(STARVATION_TICK_MS * 2)
    expect(onStarved).toHaveBeenCalledTimes(1)
    expect(onStarved).toHaveBeenCalledWith(7, 1)
    watch.disarm()
  })

  it("never fires while playback sustains — a healthy stream resets the window", () => {
    const onStarved = vi.fn()
    let t = 0
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => healthySample((t += STARVATION_TICK_MS / 1000)),
    })
    watch.arm(7)
    // Three full windows of uninterrupted playback.
    vi.advanceTimersByTime(STARVATION_WINDOW_MS * 3)
    expect(onStarved).not.toHaveBeenCalled()
    watch.disarm()
  })

  it("never fires for a stream that rebuffers briefly every 30s", () => {
    const onStarved = vi.fn()
    let t = 0
    let tick = 0
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => {
        tick++
        // One stalled tick every 15 ticks (~30s of play, one 2s stall).
        if (tick % 15 === 0) return stalledSample(t)
        return healthySample((t += STARVATION_TICK_MS / 1000))
      },
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS * 3)
    expect(onStarved).not.toHaveBeenCalled()
    watch.disarm()
  })

  it("fires a second episode when the stream keeps starving after the first", () => {
    const onStarved = vi.fn()
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => stalledSample(0),
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS + STARVATION_TICK_MS)
    expect(onStarved).toHaveBeenCalledTimes(1)
    expect(onStarved).toHaveBeenCalledWith(7, 1)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS + STARVATION_TICK_MS)
    expect(onStarved).toHaveBeenCalledTimes(2)
    expect(onStarved).toHaveBeenCalledWith(7, 2)
    watch.disarm()
  })

  it("a sustained stretch just under the threshold still starves out", () => {
    const onStarved = vi.fn()
    let t = 0
    let tick = 0
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => {
        tick++
        // 3 ticks of play (~6s) then a stall, forever — never reaches 8s.
        if (tick % 4 === 0) return stalledSample(t)
        return healthySample((t += STARVATION_TICK_MS / 1000))
      },
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS + STARVATION_TICK_MS)
    expect(onStarved).toHaveBeenCalledTimes(1)
    watch.disarm()
  })

  it("paused ticks freeze the window clock instead of counting as stalls", () => {
    const onStarved = vi.fn()
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => ({
        paused: true,
        ended: false,
        seeking: false,
        currentTime: 0,
        readyState: 4,
      }),
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS * 3)
    expect(onStarved).not.toHaveBeenCalled()
    watch.disarm()
  })

  it("never fires after disarm", () => {
    const onStarved = vi.fn()
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => stalledSample(0),
    })
    watch.arm(7)
    vi.advanceTimersByTime(10_000)
    watch.disarm()
    vi.advanceTimersByTime(STARVATION_WINDOW_MS)
    expect(onStarved).not.toHaveBeenCalled()
  })

  it("re-arming the same tune does not reset the window (or a loop would never fire)", () => {
    const onStarved = vi.fn()
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => stalledSample(0),
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS - 10_000)
    watch.arm(7)
    watch.arm(7)
    vi.advanceTimersByTime(10_000 + STARVATION_TICK_MS)
    expect(onStarved).toHaveBeenCalledTimes(1)
    watch.disarm()
  })

  it("a newer tune supersedes the old watch — the old seq never fires", () => {
    const onStarved = vi.fn()
    const watch = createLiveStarvationWatch({
      onStarved,
      readState: () => stalledSample(0),
    })
    watch.arm(7)
    vi.advanceTimersByTime(STARVATION_WINDOW_MS - 10_000)
    watch.arm(8)
    vi.advanceTimersByTime(10_000)
    expect(onStarved).not.toHaveBeenCalled()
    vi.advanceTimersByTime(STARVATION_WINDOW_MS - 10_000 + STARVATION_TICK_MS)
    expect(onStarved).toHaveBeenCalledTimes(1)
    expect(onStarved).toHaveBeenCalledWith(8, 1)
    watch.disarm()
  })

  it("thresholds bound the loop to about two minutes from first data", () => {
    // Worst case from tune: 45s start timeout (no data) or, once data
    // flows in bursts, two starvation windows (first retunes, second
    // gives up) — the spinner never loops unbounded.
    expect(STARVATION_WINDOW_MS).toBe(75_000)
    expect(STARVATION_SUSTAINED_PLAY_MS).toBe(8_000)
    expect(STARVATION_TICK_MS).toBe(2_000)
  })
})

describe("live TV starvation watch wiring (source assertions)", () => {
  const stream = readFileSync("src/scripts/stream/stream.ts", "utf8")
  const en = JSON.parse(readFileSync("src/i18n/en.json", "utf8")) as Record<
    string,
    string
  >

  it("arms the watch at mount and on playing, disarms it on give-up/error/tune change", () => {
    expect(stream).toContain("armStarvationWatch()")
    expect(stream).toContain("clearStarvationWatch()")
    expect(stream).toContain("createLiveStarvationWatch")
    // Mount-time arm sits with the other watchdogs in play().
    expect(stream).toMatch(/armDeadAudioWatchdog\(\)\n\s+armStarvationWatch\(\)/)
    // First episode retunes through the stall budget; second gives up.
    expect(stream).toContain('performStallRetune("starvation-watch")')
    expect(stream).toContain("ctx.starved = true")
  })

  it("the failure panel names starvation (and the missing audio when proven)", () => {
    expect(stream).toContain("if (ctx.starved) {")
    expect(stream).toContain('t("stream.failure.starving")')
    expect(stream).toContain('t("stream.failure.starvingAudioSuffix"')
    expect(en["stream.failure.starving"]).toMatch(/keeps stopping/i)
    expect(en["stream.failure.starvingAudioSuffix"]).toMatch(/no sound/i)
  })

  it("the dead-audio watchdog records its verdict on the tune context", () => {
    expect(stream).toContain("ctx.audioSilent = { codec: info.audioCodec")
    expect(stream).toContain("audioSilent: null as { codec: string | null; unsupported: boolean } | null,")
    expect(stream).toContain("starved: false,")
  })
})
