import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "node:fs"
import {
  BUFFERING_LOADER_DETAIL_AFTER_MS,
  LIVE_START_TIMEOUT_MS,
  createLiveStartTimeout,
  loaderDetailKey,
  shouldShowBufferingDetail,
} from "@/scripts/lib/livetv-start-timeout"

// Live TV absolute start timeout (0.11.28 follow-up, Dec 2026).
//
// The reported defect: a Live TV tune that never gets first data showed
// "Buffering…" forever. Every pre-existing watchdog needs an event
// first — the stall sentinel arms on waiting/stalled, the progress watch
// needs readyState >= 2, the dead-video/dead-audio watchdogs arm on
// playing — so a tune that never gets first data falls through all of
// them. The fix is an absolute bound on tune → first data (45s) that
// routes through the normal giveUpOnPlayback() path, the dead-video /
// dead-audio watchdogs armed at mount as well as on playing, and the
// buffering chip naming what the hls.js loader is doing after 20s.
//
// The tracker and the label/timing helpers are pure and tested here
// with fake timers; the wiring into the player module (which cannot be
// imported in node) is pinned by source assertions, the same pattern
// as tests/livetv-playback-0114-w5.test.ts.

describe("createLiveStartTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("fires at the 45s bound for a tune that never gets first data", () => {
    const onTimeout = vi.fn()
    const timeout = createLiveStartTimeout({ onTimeout })
    timeout.arm(7)
    vi.advanceTimersByTime(LIVE_START_TIMEOUT_MS - 1)
    expect(onTimeout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onTimeout).toHaveBeenCalledWith(7)
  })

  it("never fires once first data arrives", () => {
    const onTimeout = vi.fn()
    const timeout = createLiveStartTimeout({ onTimeout })
    timeout.arm(7)
    vi.advanceTimersByTime(10_000)
    timeout.markStarted()
    vi.advanceTimersByTime(LIVE_START_TIMEOUT_MS)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it("never fires after disarm", () => {
    const onTimeout = vi.fn()
    const timeout = createLiveStartTimeout({ onTimeout })
    timeout.arm(7)
    vi.advanceTimersByTime(10_000)
    timeout.disarm()
    vi.advanceTimersByTime(LIVE_START_TIMEOUT_MS)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it("a newer tune supersedes the old timer — the old seq never fires", () => {
    const onTimeout = vi.fn()
    const timeout = createLiveStartTimeout({ onTimeout })
    timeout.arm(7)
    vi.advanceTimersByTime(40_000)
    timeout.arm(8)
    vi.advanceTimersByTime(10_000)
    expect(onTimeout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LIVE_START_TIMEOUT_MS - 10_000)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onTimeout).toHaveBeenCalledWith(8)
  })

  it("respects a custom timeout", () => {
    const onTimeout = vi.fn()
    const timeout = createLiveStartTimeout({ timeoutMs: 30_000, onTimeout })
    timeout.arm(3)
    vi.advanceTimersByTime(30_000)
    expect(onTimeout).toHaveBeenCalledWith(3)
  })

  it("reports the armed seq and clears it on markStarted/disarm", () => {
    const timeout = createLiveStartTimeout({ onTimeout: () => {} })
    expect(timeout.armedSeq).toBeNull()
    timeout.arm(9)
    expect(timeout.armedSeq).toBe(9)
    timeout.markStarted()
    expect(timeout.armedSeq).toBeNull()
    timeout.arm(10)
    expect(timeout.armedSeq).toBe(10)
    timeout.disarm()
    expect(timeout.armedSeq).toBeNull()
  })
})

describe("loaderDetailKey", () => {
  it("maps every loader state to its i18n key", () => {
    expect(loaderDetailKey("manifest")).toBe("stream.bufferingDetail.manifest")
    expect(loaderDetailKey("level")).toBe("stream.bufferingDetail.level")
    expect(loaderDetailKey("fragment")).toBe("stream.bufferingDetail.fragment")
    expect(loaderDetailKey("key")).toBe("stream.bufferingDetail.key")
    expect(loaderDetailKey("buffering")).toBe("stream.bufferingDetail.buffering")
  })

  it("returns null when there is no loader to describe", () => {
    expect(loaderDetailKey(null)).toBeNull()
    // @ts-expect-error unknown state from a future hls.js event
    expect(loaderDetailKey("something-else")).toBeNull()
  })
})

describe("shouldShowBufferingDetail", () => {
  it("stays plain Buffering… for the first 20s, then earns its detail", () => {
    expect(shouldShowBufferingDetail(0, BUFFERING_LOADER_DETAIL_AFTER_MS - 1)).toBe(false)
    expect(shouldShowBufferingDetail(0, BUFFERING_LOADER_DETAIL_AFTER_MS)).toBe(true)
    expect(shouldShowBufferingDetail(1_000, 25_000)).toBe(true)
  })

  it("respects a custom threshold", () => {
    expect(shouldShowBufferingDetail(0, 5_000, 10_000)).toBe(false)
    expect(shouldShowBufferingDetail(0, 10_000, 10_000)).toBe(true)
  })
})

describe("wiring — stream.ts", () => {
  const stream = readFileSync("src/scripts/stream/stream.ts", "utf8")

  it("arms the absolute start timeout at tune time, next to the other mount-time watches", () => {
    // In play(), alongside ensureProgressWatch() / armStartWedgeWatch() —
    // a wedged first tune never fires "playing", so nothing armed there
    // alone can bound it.
    expect(stream).toContain("liveStartTimeout.arm(seq)")
    const playSlice = stream.slice(stream.indexOf("async function play("))
    expect(playSlice).toContain("liveStartTimeout.arm(seq)")
    expect(playSlice).toContain("armDeadVideoWatchdog()")
    expect(playSlice).toContain("armDeadAudioWatchdog()")
  })

  it("disarms the start timeout on first data, on error, and on give-up", () => {
    expect(stream).toContain("liveStartTimeout.markStarted()")
    expect(stream).toContain("liveStartTimeout.disarm()")
    const giveUpSlice = stream.slice(stream.indexOf("function giveUpOnPlayback("))
    expect(giveUpSlice.slice(0, 800)).toContain("liveStartTimeout.disarm()")
  })

  it("routes the timeout through giveUpOnPlayback so the failure panel (and connection-limit retry) still apply", () => {
    const trackerSlice = stream.slice(stream.indexOf("createLiveStartTimeout("))
    expect(trackerSlice).toContain("giveUpOnPlayback(ctx)")
  })

  it("keeps the no-evidence watch alive instead of letting the first check kill it", () => {
    // Dead-video: no frames / no dimensions yet is "not enough evidence",
    // not a verdict — reschedule while the check budget remains.
    expect(stream).toContain("DEAD_VIDEO_MAX_CHECKS")
    const deadVideoSlice = stream.slice(stream.indexOf("function armDeadVideoWatchdog()"))
    expect(deadVideoSlice).toContain("video.videoWidth === 0 && video.videoHeight === 0")
    // Dead-audio: no frames / no video dimensions yet — same rule.
    const deadAudioSlice = stream.slice(stream.indexOf("function armDeadAudioWatchdog()"))
    expect(deadAudioSlice).toContain("frames === null || frames === 0")
  })

  it("surfaces the loader state in the buffering chip after 20s", () => {
    expect(stream).toContain("updateBufferingChipDetail")
    expect(stream).toContain("BUFFERING_LOADER_DETAIL_AFTER_MS")
    expect(stream).toContain("loaderDetailKey(")
    expect(stream).toContain("vjs?.loaderState?.()")
  })

  it("keeps the 8s tuning overlay a hide-only timer — it still never gives up", () => {
    expect(stream).toContain("const TUNING_MAX_MS = 8000")
    const tuningSlice = stream.slice(stream.indexOf("function showTuningOverlay("))
    expect(tuningSlice.slice(0, 1200)).not.toContain("giveUpOnPlayback")
  })
})

describe("wiring — player-runtime.ts", () => {
  const runtime = readFileSync("src/scripts/lib/player-runtime.ts", "utf8")

  it("tracks the hls.js loader state from its load events", () => {
    expect(runtime).toContain("HlsLoaderState")
    expect(runtime).toContain("MANIFEST_LOADING")
    expect(runtime).toContain("FRAG_LOADING")
    expect(runtime).toContain("FRAG_LOADED")
  })

  it("exposes the loader state on the mount handle, next to codecInfo", () => {
    expect(runtime).toContain("loaderState()")
  })
})

describe("i18n — buffering detail copy", () => {
  const en = JSON.parse(readFileSync("src/i18n/en.json", "utf8")) as Record<string, string>

  it("has a plain-English label for every loader state", () => {
    for (const key of [
      "stream.bufferingDetail.manifest",
      "stream.bufferingDetail.level",
      "stream.bufferingDetail.fragment",
      "stream.bufferingDetail.key",
      "stream.bufferingDetail.buffering",
    ]) {
      expect(en[key], `${key} missing`).toBeTruthy()
      expect(en[key]).not.toContain("manifest")
      expect(en[key]).not.toContain("HLS")
    }
  })
})
