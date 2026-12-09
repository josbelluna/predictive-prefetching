/**
 * Wire format for telemetry.
 *
 * `v` and `sid` from the event envelope are sent once per batch; ingestion
 * copies them onto every stored row.
 */

export const SCHEMA_VERSION = 2;

/** A route template from the route manifest, such as `/products/[id]`. */
export type Route = string;

export type NavType = "initial" | "push" | "pop";
/** How a navigation started: `programmatic` covers buttons and other code that changes the route. */
export type NavTrigger = "click" | "key" | "form" | "back" | "programmatic";
/** How the mapper that decided a prefetch was built. */
export type PrefetchSource = "counter" | "graph" | "ml";
/** The mapper condition that fired. */
export type PrefetchRule = "land" | "scroll" | "dwell" | "area" | "hover" | "form";
/**
 * Where the executor found a URL for the predicted template.
 * `learned` is a pathname from the mapper's `links` that is not a link on the page.
 */
export type PrefetchVia = "link" | "learned" | "static" | "params" | "recent" | "app";
export const PREFETCH_VIAS: readonly PrefetchVia[] = ["link", "learned", "static", "params", "recent", "app"];
/** `off` collects telemetry without prefetching; `mapper` applies the mapper's rules. */
export type Mode = "off" | "mapper";
/**
 * The prefetching strategy assigned to this anonymous session. `guessjs` runs
 * the Guess.js library's own runtime over concrete pages, and `speculation`
 * leaves prefetching to the browser's Speculation Rules, both with the
 * executor off.
 */
export type ExperimentArm = "off" | "stock" | "counter" | "graph" | "ml" | "guessjs" | "speculation";
export const EXPERIMENT_ARMS: readonly ExperimentArm[] = ["off", "stock", "counter", "graph", "ml", "guessjs", "speculation"];

interface EventBase<T extends string> {
  /** Monotonic per session. */
  seq: number;
  /** Milliseconds since session start. */
  t: number;
  type: T;
  /** Route that was active when the event happened. */
  route: Route;
}

export interface PageviewEvent extends EventBase<"pageview"> {
  /** Previous page view's route in this tab session, or `null` for the first one. */
  prev_route: Route | null;
  nav_type: NavType;
  /**
   * The page's normalized pathname (no query string or fragment, `basePath`
   * stripped). Absent from SDKs that only sent templates.
   */
  path?: string;
}

export interface ScrollEvent extends EventBase<"scroll"> {
  depth_pct: number;
}

export interface HoverEvent extends EventBase<"hover"> {
  target_route: Route;
  dwell_ms: number;
}

/** The pointer rested in a link group; emitted when it leaves (`t` is the end time). */
export interface AreaEvent extends EventBase<"area"> {
  group: string;
  dwell_ms: number;
}

/** The user first focused or typed in a tracked form on this page view. */
export interface FormEvent extends EventBase<"form"> {
  /** A `data-pp-form` slug, or the template the form's `action` resolves to. */
  form: string;
}

export interface PrefetchEvent extends EventBase<"prefetch"> {
  target_route: Route;
  source: PrefetchSource;
  rule: PrefetchRule;
  /** Absent from SDKs older than URL resolution, which only used links. */
  via?: PrefetchVia;
  /** The mapper's probability for the target, in 0..1, rounded to two decimals. */
  p: number;
  bytes?: number;
}

export interface NavigationEvent extends EventBase<"navigation"> {
  /** The route the user landed on. */
  to_route: Route;
  /** The route a link or form asked for, only when a redirect led elsewhere. */
  requested_route?: Route;
  trigger: NavTrigger;
  /** The navigation loaded a new document. Absent from SDKs that only saw link clicks unload the page. */
  hard?: boolean;
  was_prefetched: boolean;
  /** Navigation start to the new route's ready marker; `null` if the marker never appeared. */
  latency_ms: number | null;
}

export type TelemetryEvent = PageviewEvent | ScrollEvent | HoverEvent | AreaEvent | FormEvent | PrefetchEvent | NavigationEvent;

export type EventType = TelemetryEvent["type"];

export const EVENT_TYPES: readonly EventType[] = ["pageview", "scroll", "hover", "area", "form", "prefetch", "navigation"];

/** Payload of an event of type `T`, without the envelope fields. */
export type EventPayload<T extends EventType> = Omit<
  Extract<TelemetryEvent, { type: T }>,
  keyof EventBase<string>
>;

export interface EventBatch {
  v: typeof SCHEMA_VERSION;
  site: string;
  sid: string;
  events: TelemetryEvent[];
}

/** Response of `GET /v1/config`. */
export interface SiteConfig {
  arm: ExperimentArm;
  learning_enabled: boolean;
  mode: Mode;
  telemetry_sample_rate: number;
  /** Where the executor loads the mapper from; `null` when the server has none yet. */
  mapper_url: string | null;
}
