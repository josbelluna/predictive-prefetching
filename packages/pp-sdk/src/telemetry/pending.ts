import type { TelemetryEvent } from "./schema";

export interface Pending<E extends TelemetryEvent> {
  readonly event: E;
  readonly done: boolean;
  /** Emit the event as it is now. */
  resolve(): void;
}

/**
 * Events whose `seq` and `t` are fixed when they happen but whose payload is
 * completed later: `navigation` waits for the new route's ready marker,
 * `prefetch` waits for Resource Timing bytes. On timeout (or `settleAll`, at
 * `pagehide`), `onTimeout` fills in the fallback values and the event is emitted.
 */
export class PendingEvents {
  private readonly items = new Set<{ settle: () => void }>();

  constructor(private readonly emit: (event: TelemetryEvent) => void) {}

  get size(): number {
    return this.items.size;
  }

  hold<E extends TelemetryEvent>(event: E, timeoutMs: number, onTimeout?: (event: E) => void): Pending<E> {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.items.delete(entry);
      this.emit(event);
    };
    const settle = () => {
      if (done) return;
      onTimeout?.(event);
      finish();
    };
    const entry = { settle };
    const timer = setTimeout(settle, timeoutMs);
    this.items.add(entry);
    return {
      event,
      get done() {
        return done;
      },
      resolve: finish,
    };
  }

  /** Emit every pending event now, with its fallback values. */
  settleAll(): void {
    for (const entry of [...this.items]) entry.settle();
  }
}
