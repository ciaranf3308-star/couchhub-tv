/**
 * Live TV mid-playback starvation watch.
 *
 * 0.11.29 (Dec 2026): a Live TV tune that gets first data but then
 * starves in bursts — ~2s of picture, ~3s of spinner, forever —
 * fell through every pre-existing guard:
 *
 *   - the stall sentinel arms a 30s timer on waiting/stalled and is
 *     cleared by every `playing` event, so a stall that never lasts
 *     30s continuously never fires it;
 *   - the progress watch needs currentTime frozen for 2×5s ticks,
 *     but currentTime advances during each brief picture window;
 *   - the dead-video/dead-audio watchdogs re-arm on every `playing`
 *     with a fresh baseline, so a verdict needing 3s of advance from
 *     that baseline is never reached;
 *   - the absolute start timeout (0.11.28 follow-up) only covers
 *     tune → first data, and first data arrived.
 *
 * This module owns the one signal none of those observe: the
 * play/stall duty cycle. It samples the video element on a short
 * tick and watches for a sustained stretch of continuous playback.
 * If no stretch of STARVATION_SUSTAINED_PLAY_MS is reached inside a
 * STARVATION_WINDOW_MS observation window, the stream is starving
 * and the caller's onStarved fires. A healthy stream reaches the
 * sustained stretch in seconds and resets the window, so normal
 * rebuffering never trips it. The caller routes the first episode
 * through the existing stall-retune budget and escalates the second
 * to giveUpOnPlayback(), so the loop is bounded and ends on the
 * failure panel with a retry action instead of spinning forever.
 */

/** How often the video element is sampled. */
export const STARVATION_TICK_MS = 2_000

/** Observation window: no sustained playback inside this long means starving. */
export const STARVATION_WINDOW_MS = 75_000

/** One continuous stretch of playback this long proves the stream is healthy. */
export const STARVATION_SUSTAINED_PLAY_MS = 8_000

/** Minimal video-element snapshot the watch needs. */
export interface StarvationSample {
  paused: boolean
  ended: boolean
  seeking: boolean
  currentTime: number
  readyState: number
}

export function createLiveStarvationWatch(opts: {
  /** Called with (seq, 1-based episode number) when a window starves out. */
  onStarved: (seq: number, attempt: number) => void
  /** Reads the current video state; null suspends the watch for this tick. */
  readState: () => StarvationSample | null
  tickMs?: number
  windowMs?: number
  sustainedPlayMs?: number
}) {
  const tickMs = opts.tickMs ?? STARVATION_TICK_MS
  const windowMs = opts.windowMs ?? STARVATION_WINDOW_MS
  const sustainedPlayMs = opts.sustainedPlayMs ?? STARVATION_SUSTAINED_PLAY_MS
  let timer: ReturnType<typeof setInterval> | null = null
  let armedSeq: number | null = null
  let attempt = 0
  let windowElapsedMs = 0
  let continuousPlayedMs = 0
  let lastCurrentTime: number | null = null

  const resetWindow = () => {
    windowElapsedMs = 0
    continuousPlayedMs = 0
    lastCurrentTime = null
  }

  const tick = () => {
    const sample = opts.readState()
    if (!sample) return // Suspended (no video / radio / hidden) — window clock freezes.
    if (sample.paused || sample.ended || sample.seeking) return // User state, not a stall.
    windowElapsedMs += tickMs
    const advancing =
      lastCurrentTime !== null &&
      sample.currentTime > lastCurrentTime &&
      sample.readyState >= 3
    lastCurrentTime = sample.currentTime
    if (advancing) {
      continuousPlayedMs += tickMs
      if (continuousPlayedMs >= sustainedPlayMs) {
        // Healthy: a sustained stretch resets the observation window.
        resetWindow()
        return
      }
    } else {
      // Stalled: no advance (or not enough data to play) breaks the stretch.
      continuousPlayedMs = 0
    }
    if (windowElapsedMs < windowMs) return
    attempt += 1
    const seq = armedSeq
    resetWindow()
    if (seq !== null) opts.onStarved(seq, attempt)
  }

  return {
    /**
     * Starts watching for this tune. Idempotent per seq: re-arming the
     * same tune (mount + first `playing`) must not reset the window,
     * or a looping stream would never starve out.
     */
    arm(seq: number) {
      if (armedSeq === seq && timer) return
      if (timer) clearInterval(timer)
      armedSeq = seq
      attempt = 0
      resetWindow()
      timer = setInterval(tick, tickMs)
    },
    disarm() {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      armedSeq = null
      attempt = 0
      resetWindow()
    },
    get armedSeq() {
      return armedSeq
    },
  }
}
