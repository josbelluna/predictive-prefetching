import type { Route } from "../schema";
import type { Collector, CollectorContext } from "./context";

/**
 * `hover`: emitted when the pointer leaves an internal link or clicks it,
 * with the dwell time (`t` is the end time, so the hover started at
 * `t - dwell_ms`). On touch devices a `touchstart` on a link is a hover with
 * `dwell_ms = 0`.
 */
export class HoverCollector implements Collector {
  private current: { anchor: Element; route: Route; at: number } | undefined;

  constructor(private readonly ctx: CollectorContext) {}

  start(): void {
    const { doc } = this.ctx;
    doc.addEventListener("pointerover", this.onOver, { passive: true });
    doc.addEventListener("pointerout", this.onOut, { passive: true });
    doc.addEventListener("touchstart", this.onTouch, { capture: true, passive: true });
    doc.addEventListener("click", this.onClick, { capture: true, passive: true });
  }

  stop(): void {
    const { doc } = this.ctx;
    doc.removeEventListener("pointerover", this.onOver);
    doc.removeEventListener("pointerout", this.onOut);
    doc.removeEventListener("touchstart", this.onTouch, { capture: true });
    doc.removeEventListener("click", this.onClick, { capture: true });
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
    const dwell = Math.max(0, Math.round(this.ctx.now() - current.at));
    const event = this.ctx.event("hover", { target_route: current.route, dwell_ms: dwell });
    if (event) this.ctx.emit(event);
  }

  private readonly onOver = (e: PointerEvent): void => {
    if (e.pointerType === "touch") return;
    const link = this.ctx.resolveLink(e.target);
    if (!link || this.current?.anchor === link.anchor) return;
    this.end();
    this.current = { anchor: link.anchor, route: link.route, at: this.ctx.now() };
  };

  private readonly onOut = (e: PointerEvent): void => {
    const current = this.current;
    if (!current) return;
    const related = e.relatedTarget;
    if (related instanceof Node && current.anchor.contains(related)) return;
    if (e.target instanceof Node && !current.anchor.contains(e.target)) return;
    this.end();
  };

  // The page may take a while to swap after a click; that wait is not dwell.
  private readonly onClick = (e: MouseEvent): void => {
    if (this.current && e.target instanceof Node && this.current.anchor.contains(e.target)) this.end();
  };

  private readonly onTouch = (e: TouchEvent): void => {
    const link = this.ctx.resolveLink(e.target);
    if (!link) return;
    const event = this.ctx.event("hover", { target_route: link.route, dwell_ms: 0 });
    if (event) this.ctx.emit(event);
  };
}
