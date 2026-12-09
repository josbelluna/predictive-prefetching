import type { Cancel } from "../util/idle";
import type { TelemetryLimits } from "./limits";
import type { EventBatch, TelemetryEvent } from "./schema";
import type { SendMode, Transport } from "./transport";

/**
 * `pending`: buffering until the sampling decision is known.
 * `on`: uploading. `off`: not sampled or stopped; everything is discarded.
 */
export type BatcherGate = "pending" | "on" | "off";

export type Envelope = Omit<EventBatch, "events">;

export interface PackedBatch {
  body: string;
  bytes: number;
  events: TelemetryEvent[];
}

const encoder = new TextEncoder();
const byteLength = (s: string) => encoder.encode(s).length;
const RATE_WINDOW_MS = 60_000;

/**
 * Greedily pack events (in order) into batches of at most `maxBytes`.
 * An event that cannot fit even on its own is returned in `dropped`.
 */
export function packBatches(
  envelope: Envelope,
  events: readonly TelemetryEvent[],
  maxBytes: number,
): { batches: PackedBatch[]; dropped: TelemetryEvent[] } {
  const empty = JSON.stringify({ ...envelope, events: [] });
  // `empty` ends in `[]}`; events are spliced in between the brackets.
  const head = empty.slice(0, -2);
  const overhead = byteLength(empty);
  const batches: PackedBatch[] = [];
  const dropped: TelemetryEvent[] = [];
  let parts: string[] = [];
  let members: TelemetryEvent[] = [];
  let size = overhead;

  const close = () => {
    if (members.length === 0) return;
    batches.push({ body: `${head}${parts.join(",")}]}`, bytes: size, events: members });
    parts = [];
    members = [];
    size = overhead;
  };

  for (const event of events) {
    const json = JSON.stringify(event);
    const bytes = byteLength(json);
    if (overhead + bytes > maxBytes) {
      dropped.push(event);
      continue;
    }
    if (members.length > 0 && size + 1 + bytes > maxBytes) close();
    size += (members.length > 0 ? 1 : 0) + bytes;
    parts.push(json);
    members.push(event);
  }
  close();
  return { batches, dropped };
}

export interface BatcherDeps {
  limits: TelemetryLimits;
  url: string;
  envelope: () => Envelope;
  transport: Transport;
  /** Monotonic ms, e.g. `performance.now()`. */
  now: () => number;
  scheduleIdle: (cb: () => void) => Cancel;
  onSend?: (batch: PackedBatch, mode: SendMode) => void;
}

/** Event buffer and its flush policy. */
export class Batcher {
  private buffer: TelemetryEvent[] = [];
  private gate: BatcherGate = "pending";
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private cancelIdle: Cancel | undefined;
  private inFlight = false;
  private failures = 0;
  private sendTimes: number[] = [];

  constructor(private readonly deps: BatcherDeps) {}

  get size(): number {
    return this.buffer.length;
  }

  get state(): BatcherGate {
    return this.gate;
  }

  enqueue(event: TelemetryEvent): void {
    if (this.gate === "off") return;
    this.buffer.push(event);
    this.evictOverflow();
    if (this.gate !== "on") return;
    if (this.buffer.length >= this.deps.limits.flushMaxEvents) this.requestFlush();
    else this.ensureTimer();
  }

  setGate(gate: BatcherGate): void {
    this.gate = gate;
    if (gate === "off") {
      this.buffer = [];
      this.clearTimers();
    } else if (gate === "on" && this.buffer.length > 0) {
      if (this.buffer.length >= this.deps.limits.flushMaxEvents) this.requestFlush();
      else this.ensureTimer();
    }
  }

  /** `fetch`: send the next batch (rate limited). `beacon`: send everything now, for `pagehide`. */
  flush(mode: SendMode = "fetch"): void {
    if (mode === "beacon") this.flushBeacon();
    else void this.flushFetch();
  }

  dispose(): void {
    this.clearTimers();
    this.buffer = [];
    this.gate = "off";
  }

  private clearTimers(): void {
    if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.cancelIdle?.();
    this.flushTimer = this.retryTimer = this.cancelIdle = undefined;
  }

  private ensureTimer(delay = this.deps.limits.flushIntervalMs): void {
    if (this.flushTimer !== undefined || this.retryTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.requestFlush();
    }, delay);
  }

  private requestFlush(): void {
    if (this.cancelIdle) return;
    this.cancelIdle = this.deps.scheduleIdle(() => {
      this.cancelIdle = undefined;
      void this.flushFetch();
    });
  }

  private evictOverflow(): void {
    const excess = this.buffer.length - this.deps.limits.maxBufferEvents;
    if (excess > 0) this.buffer.splice(0, excess);
  }

  private takeSorted(): TelemetryEvent[] {
    const events = this.buffer.sort((a, b) => a.seq - b.seq);
    this.buffer = [];
    return events;
  }

  /** Fetch sends allowed per minute, keeping one slot for the final beacon. */
  private rateLimitDelay(): number {
    const now = this.deps.now();
    this.sendTimes = this.sendTimes.filter((at) => now - at < RATE_WINDOW_MS);
    const allowed = Math.max(1, this.deps.limits.maxBatchesPerMinute - 1);
    if (this.sendTimes.length < allowed) return 0;
    return this.sendTimes[0]! + RATE_WINDOW_MS - now;
  }

  private async flushFetch(): Promise<void> {
    if (this.gate !== "on" || this.inFlight || this.retryTimer !== undefined || this.buffer.length === 0) return;
    const wait = this.rateLimitDelay();
    if (wait > 0) {
      if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
      this.ensureTimer(wait);
      return;
    }

    const { limits, url, transport } = this.deps;
    const pending = this.takeSorted();
    const { batches } = packBatches(this.deps.envelope(), pending, limits.maxBatchBytes);
    const [batch, ...rest] = batches;
    this.buffer = rest.flatMap((b) => b.events).concat(this.buffer);
    if (!batch) return;

    this.inFlight = true;
    this.sendTimes.push(this.deps.now());
    this.deps.onSend?.(batch, "fetch");
    const result = await transport.send(url, batch.body, "fetch");
    this.inFlight = false;

    if (!result.ok && result.retry && this.gate === "on") {
      this.buffer = batch.events.concat(this.buffer);
      this.evictOverflow();
      this.failures++;
      const backoff = Math.min(limits.retryMaxMs, limits.retryBaseMs * 2 ** (this.failures - 1));
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.requestFlush();
      }, backoff);
      return;
    }
    this.failures = 0;
    if (this.buffer.length >= limits.flushMaxEvents || rest.length > 0) this.requestFlush();
    else if (this.buffer.length > 0) this.ensureTimer();
  }

  private flushBeacon(): void {
    if (this.gate !== "on" || this.buffer.length === 0) return;
    const { limits, url, transport } = this.deps;
    for (const batch of packBatches(this.deps.envelope(), this.takeSorted(), limits.maxBatchBytes).batches) {
      this.deps.onSend?.(batch, "beacon");
      void transport.send(url, batch.body, "beacon");
    }
  }
}
