import type { Collector, CollectorContext, HideReason } from "./context";

/**
 * Page lifecycle: `visibilitychange` to hidden and `pagehide` end the session
 * (and flush with `sendBeacon`); returning to the tab or a back/forward cache
 * restore resumes it.
 */
export class LifecycleCollector implements Collector {
  constructor(
    private readonly ctx: CollectorContext,
    private readonly handlers: { hide(reason: HideReason): void; show(restored: boolean): void },
  ) {}

  start(): void {
    const { win, doc } = this.ctx;
    win.addEventListener("pagehide", this.onPageHide);
    win.addEventListener("pageshow", this.onPageShow);
    doc.addEventListener("visibilitychange", this.onVisibility);
  }

  stop(): void {
    const { win, doc } = this.ctx;
    win.removeEventListener("pagehide", this.onPageHide);
    win.removeEventListener("pageshow", this.onPageShow);
    doc.removeEventListener("visibilitychange", this.onVisibility);
  }

  private readonly onPageHide = (): void => {
    this.handlers.hide("pagehide");
  };

  private readonly onPageShow = (e: PageTransitionEvent): void => {
    if (e.persisted) this.handlers.show(true);
  };

  private readonly onVisibility = (): void => {
    if (this.ctx.doc.visibilityState === "hidden") this.handlers.hide("hidden");
    else this.handlers.show(false);
  };
}
