/** Tunables and their defaults. */
export interface TelemetryLimits {
  /** Flush when the buffer has been non-empty this long. */
  flushIntervalMs: number;
  /** Flush when the buffer reaches this many events. */
  flushMaxEvents: number;
  /** Maximum serialized batch size in bytes (`sendBeacon` is commonly capped near 64 KB). */
  maxBatchBytes: number;
  /** Buffer cap while config is pending or uploads fail; the oldest events are evicted first. */
  maxBufferEvents: number;
  /** Server limit per session (`429` above it). The client keeps one slot free for the `pagehide` beacon. */
  maxBatchesPerMinute: number;
  /** Retry backoff after a failed upload: base, doubled per failure, capped. */
  retryBaseMs: number;
  retryMaxMs: number;
  scrollStepPct: number;
  scrollThrottleMs: number;
  /** A `navigation` whose ready marker never appears is sent with `latency_ms: null` after this. */
  navigationTimeoutMs: number;
  /** A click this recent counts as the trigger of the next route change (or of a full-page unload). */
  clickIntentMs: number;
  /** A route change to somewhere other than a clicked link's pathname this soon after the click is a redirect of that click. */
  redirectIntentMs: number;
  /** Resource Timing entries for a prefetched path are summed over this window. */
  prefetchBytesWindowMs: number;
  /** Longest wait for a page's ready marker before scanning links. */
  settleTimeoutMs: number;
  configTimeoutMs: number;
}

export const DEFAULT_LIMITS: TelemetryLimits = {
  flushIntervalMs: 5_000,
  flushMaxEvents: 32,
  maxBatchBytes: 60 * 1024,
  maxBufferEvents: 1_000,
  maxBatchesPerMinute: 10,
  retryBaseMs: 5_000,
  retryMaxMs: 60_000,
  scrollStepPct: 5,
  scrollThrottleMs: 250,
  navigationTimeoutMs: 10_000,
  clickIntentMs: 10_000,
  redirectIntentMs: 5_000,
  prefetchBytesWindowMs: 3_000,
  settleTimeoutMs: 3_000,
  configTimeoutMs: 5_000,
};
