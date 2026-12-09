import type { LinkGroup } from "../groups";
import type { Collector, CollectorContext } from "./context";

/** Shorter rests are passes on the way somewhere else and are not reported. */
export const AREA_REPORT_MIN_MS = 100;

/**
 * `area`: emitted when a mouse or pen pointer leaves a link group (or the
 * route changes, or the page is hidden), with the time it rested there.
 */
export class AreaCollector implements Collector {
  private current: { group: LinkGroup; at: number } | undefined;

  constructor(private readonly ctx: CollectorContext) {}

  start(): void {
    this.ctx.doc.addEventListener("pointerover", this.onOver, { passive: true });
    this.ctx.doc.addEventListener("pointerout", this.onOut, { passive: true });
  }

  stop(): void {
    this.ctx.doc.removeEventListener("pointerover", this.onOver);
    this.ctx.doc.removeEventListener("pointerout", this.onOut);
    this.current = undefined;
  }

  beforeRouteChange(): void {
    this.end();
  }

  onHide(): void {
    this.end();
  }

  private end(): void {
    const current = this.current;
    this.current = undefined;
    if (!current) return;
    const dwell = Math.round(this.ctx.now() - current.at);
    if (dwell < AREA_REPORT_MIN_MS) return;
    const event = this.ctx.event("area", { group: current.group.id, dwell_ms: dwell });
    if (event) this.ctx.emit(event);
  }

  private readonly onOver = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    const group = this.ctx.groups.groupOf(e.target);
    if (group?.container === this.current?.group.container) return;
    this.end();
    if (group) this.current = { group, at: this.ctx.now() };
  };

  /** Leaving the document entirely. */
  private readonly onOut = (e: PointerEvent): void => {
    if (e.relatedTarget === null) this.end();
  };
}
