import { throttle } from "../../util/idle";
import { scrollDepthPct } from "../quantize";
import type { Collector, CollectorContext } from "./context";

/** `scroll`: maximum scroll depth, emitted when it grows by `scrollStepPct` or more (throttled). */
export class ScrollCollector implements Collector {
  private maxEmitted = 0;
  private readonly throttled;

  constructor(private readonly ctx: CollectorContext) {
    this.throttled = throttle(() => this.check(), ctx.limits.scrollThrottleMs, () => ctx.now());
  }

  start(): void {
    this.ctx.win.addEventListener("scroll", this.onScroll, { passive: true });
  }

  stop(): void {
    this.ctx.win.removeEventListener("scroll", this.onScroll);
    this.throttled.cancel();
  }

  beforeRouteChange(): void {
    this.throttled.cancel();
  }

  onPageview(): void {
    this.maxEmitted = 0;
  }

  /** Baseline once the page settles: a short page is seen in full without scrolling. */
  onSettled(): void {
    this.check();
  }

  check(): void {
    const { win, doc, limits } = this.ctx;
    const depth = scrollDepthPct(win.scrollY, win.innerHeight, doc.documentElement.scrollHeight);
    if (depth - this.maxEmitted < limits.scrollStepPct) return;
    const event = this.ctx.event("scroll", { depth_pct: depth });
    if (!event) return;
    this.maxEmitted = depth;
    this.ctx.emit(event);
  }

  private readonly onScroll = (): void => {
    this.throttled.call();
  };
}
