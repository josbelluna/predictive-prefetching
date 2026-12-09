import { formId, formOf } from "../forms";
import type { Collector, CollectorContext } from "./context";

/** `form`: the first focus or input in each tracked form, once per page view. Nothing about the fields is read. */
export class FormCollector implements Collector {
  private readonly seen = new Set<string>();

  constructor(private readonly ctx: CollectorContext) {}

  start(): void {
    this.ctx.doc.addEventListener("focusin", this.onInteract, { capture: true, passive: true });
    this.ctx.doc.addEventListener("input", this.onInteract, { capture: true, passive: true });
  }

  stop(): void {
    this.ctx.doc.removeEventListener("focusin", this.onInteract, { capture: true });
    this.ctx.doc.removeEventListener("input", this.onInteract, { capture: true });
    this.seen.clear();
  }

  beforeRouteChange(): void {
    this.seen.clear();
  }

  private readonly onInteract = (e: Event): void => {
    const form = formOf(e.target);
    const id = form && formId(form, this.ctx.matcher, this.ctx.doc.baseURI);
    if (id === undefined || this.seen.has(id)) return;
    const event = this.ctx.event("form", { form: id });
    if (!event) return;
    this.seen.add(id);
    this.ctx.emit(event);
  };
}
