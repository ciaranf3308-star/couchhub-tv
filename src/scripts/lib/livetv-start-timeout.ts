/**
 * Live TV absolute start timeout + buffering-chip loader detail.
 *
 * 0.11.28 follow-up (Dec 2026): a Live TV tune that never gets first
 * data showed "Buffering…" forever. Every pre-existing watchdog needs
 * an event first — the stall sentinel arms on waiting/stalled, the
 * progress watch needs readyState >= 2, the dead-video/dead-audio
 * watchdogs arm on playing — so a tune that never gets first data
 * falls through all of them. This module owns the pieces that close
 * that hole and are unit-testable without a player:
 *
 *   - an absolute start timeout: a tune that hasn't reached first
 *     data within LIVE_START_TIMEOUT_MS gives up via the caller's
 *     onTimeout, which routes through the normal giveUpOnPlayback()
 *     path (failure panel + connection-limit auto-retry intact).
 *   - the buffering-chip detail: after
 *     BUFFERING_LOADER_DETAIL_AFTER_MS of continuous buffering the
 *     chip names what the hls.js loader is doing (or how long it has
 *     waited when there is no loader to describe).
 */

/** A tune that hasn't reached first data by this point never will — give up and show the failure panel. */
export const LIVE_START_TIMEOUT_MS = 45_000

/** How long the buffering chip reads just "Buffering…" before it names what the loader is doing. */
export const BUFFERING_LOADER_DETAIL_AFTER_MS = 20_000

/** How often the buffering-chip detail refreshes while a tune is still waiting. */
export const BUFFERING_LOADER_DETAIL_TICK_MS = 5_000

/**
 * What the hls.js loader is doing, as tracked in player-runtime.
 * null = no hls.js loader (native transport / not an HLS mount).
 */
export type HlsLoaderState =
  | "manifest"
  | "level"
  | "fragment"
  | "key"
  | "buffering"
  | null

/** i18n key for each loader state — the chip reads "Buffering… · <label>". */
export const HLS_LOADER_STATE_LABEL_KEYS: Record<
  Exclude<HlsLoaderState, null>,
  string
> = {
  manifest: "stream.bufferingDetail.manifest",
  level: "stream.bufferingDetail.level",
  fragment: "stream.bufferingDetail.fragment",
  key: "stream.bufferingDetail.key",
  buffering: "stream.bufferingDetail.buffering",
}

/** i18n key for the current loader state, or null when there is no loader to describe. */
export function loaderDetailKey(loaderState: HlsLoaderState): string | null {
  if (!loaderState) return null
  return HLS_LOADER_STATE_LABEL_KEYS[loaderState] ?? null
}

/** True once the buffering chip has been up long enough to earn its detail line. */
export function shouldShowBufferingDetail(
  bufferingSinceMs: number,
  nowMs: number,
  detailAfterMs: number = BUFFERING_LOADER_DETAIL_AFTER_MS,
): boolean {
  return nowMs - bufferingSinceMs >= detailAfterMs
}

/**
 * Absolute start timeout for one tune. Armed at tune time; disarmed by
 * first data (markStarted), by a newer tune (re-arm), or explicitly.
 * The seq guard stops a timer armed by an earlier tune from firing
 * against the mount that replaced it.
 */
export function createLiveStartTimeout(opts: {
  timeoutMs?: number
  onTimeout: (seq: number) => void
}) {
  const timeoutMs = opts.timeoutMs ?? LIVE_START_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  let armedSeq: number | null = null
  let started = false
  const clear = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    arm(seq: number) {
      clear()
      armedSeq = seq
      started = false
      timer = setTimeout(() => {
        timer = null
        if (armedSeq === seq && !started) opts.onTimeout(seq)
      }, timeoutMs)
    },
    /** First data arrived — the tune is alive, the timeout is done. */
    markStarted() {
      started = true
      clear()
      armedSeq = null
    },
    disarm() {
      clear()
      armedSeq = null
    },
    get armedSeq() {
      return armedSeq
    },
  }
}
