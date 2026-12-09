import { vi } from "vitest";
import { createTelemetry, type Telemetry, type TelemetryOptions } from "../src/telemetry/telemetry";
import type { RouteManifest } from "../src/telemetry/manifest";
import type { EventBatch, EventType, SiteConfig, TelemetryEvent } from "../src/telemetry/schema";
import type { SendMode, SendResult, Transport } from "../src/telemetry/transport";

export const manifest: RouteManifest = {
  routes: ["/", "/docs", "/docs/[section]/[page]", "/products/[id]", "/cart"],
};

export const learningConfig: SiteConfig = {
  arm: "counter",
  learning_enabled: true,
  mode: "mapper",
  telemetry_sample_rate: 1,
  mapper_url: null,
};

export interface SentBatch {
  url: string;
  body: string;
  mode: SendMode;
  batch: EventBatch;
}

export function fakeTransport(respond: () => SendResult = () => ({ ok: true })) {
  const sent: SentBatch[] = [];
  const state = { respond };
  const transport: Transport = {
    send: vi.fn(async (url: string, body: string, mode: SendMode) => {
      sent.push({ url, body, mode, batch: JSON.parse(body) as EventBatch });
      return state.respond();
    }),
  };
  return { transport, sent, state };
}

export interface Harness {
  pp: Telemetry;
  events: TelemetryEvent[];
  sent: SentBatch[];
  transport: Transport;
  ofType<T extends EventType>(type: T): Extract<TelemetryEvent, { type: T }>[];
}

export function startTelemetry(options: Partial<TelemetryOptions> = {}): Harness {
  const events: TelemetryEvent[] = [];
  const { transport, sent } = fakeTransport();
  const pp = createTelemetry({
    site: "test-site",
    manifest,
    config: learningConfig,
    allowAutomation: true,
    transport,
    onEvent: (e) => events.push(e),
    ...options,
  });
  pp.start();
  return {
    pp,
    events,
    sent,
    transport: options.transport ?? transport,
    ofType: (type) => events.filter((e) => e.type === type) as never,
  };
}

/** Reset DOM, URL and session state between tests. */
export function resetPage(path = "/"): void {
  document.body.innerHTML = "";
  sessionStorage.clear();
  window.history.replaceState(null, "", path);
  window.scrollTo(0, 0);
}

export function setRect(el: Element, rect: { left: number; top: number; width: number; height: number }): void {
  el.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => rect,
    }) as DOMRect;
}

export function addLink(href: string, rect?: { left: number; top: number; width: number; height: number }): HTMLAnchorElement {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  a.textContent = href;
  document.body.appendChild(a);
  if (rect) setRect(a, rect);
  return a;
}

export function pointer(type: string, target: EventTarget, init: PointerEventInit = {}): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", ...init }));
}

export function setScroll(scrollY: number, scrollHeight: number): void {
  Object.defineProperty(window, "scrollY", { value: scrollY, configurable: true });
  Object.defineProperty(document.documentElement, "scrollHeight", { value: scrollHeight, configurable: true });
}

export function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Settle: two animation frames plus the idle fallback. */
export async function settle(ms = 100): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}
