import {
  EVENT_TYPES,
  FORM_SLUG_PATTERN,
  GROUP_ID_PATTERN,
  LEGACY_COUNTER_METHOD,
  PREFETCH_VIAS,
  SCHEMA_VERSION,
  type EventBatch,
  type RouteMatcher,
  type TelemetryEvent,
} from "pp-sdk";

/**
 * Batch validation for `POST /pp/v1/events`.
 * Unknown fields are rejected, so an SDK change that starts sending
 * something new (for example, a link's URL) fails loudly here.
 */

export type ValidationResult =
  /** `droppedPath`: page views kept without their `path` because it does not match their `route`. */
  | { ok: true; batch: EventBatch; droppedUnknownRoute: number; droppedPath: number }
  | { ok: false; errors: string[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const U32_MAX = 0xffffffff;
const MAX_EVENTS = 2_000;
const MAX_TEMPLATE_LENGTH = 200;
const MAX_PATH_LENGTH = 1_024;

const ENVELOPE_KEYS = ["seq", "t", "type", "route"];
const PAYLOAD_KEYS: Record<TelemetryEvent["type"], { required: string[]; optional?: string[] }> = {
  pageview: { required: ["prev_route", "nav_type"], optional: ["path"] },
  scroll: { required: ["depth_pct"] },
  hover: { required: ["target_route", "dwell_ms"] },
  area: { required: ["group", "dwell_ms"] },
  form: { required: ["form"] },
  prefetch: { required: ["target_route", "source", "rule", "p"], optional: ["via", "bytes"] },
  navigation: { required: ["to_route", "trigger", "was_prefetched", "latency_ms"], optional: ["requested_route", "hard"] },
};

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const oneOf = (v: unknown, values: readonly string[]) => typeof v === "string" && values.includes(v);
const isTemplate = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("/") && v.length <= MAX_TEMPLATE_LENGTH;
const isPath = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("/") && v.length <= MAX_PATH_LENGTH && !/[?#\s]/.test(v);

/**
 * With a `matcher`, a page view's `path` must match its `route` under the
 * server's manifest; otherwise the page view is kept without it, so a client
 * with an older manifest still contributes its templates.
 */
export function validateBatch(body: unknown, knownRoutes: ReadonlySet<string>, matcher?: RouteMatcher): ValidationResult {
  const errors: string[] = [];
  if (!isObject(body)) return { ok: false, errors: ["body is not a JSON object"] };
  const extra = Object.keys(body).filter((k) => !["v", "site", "sid", "events"].includes(k));
  if (extra.length) errors.push(`unknown batch fields: ${extra.join(", ")}`);
  if (body.v !== SCHEMA_VERSION) errors.push(`v must be ${SCHEMA_VERSION}`);
  if (typeof body.site !== "string" || body.site.length === 0 || body.site.length > 64) errors.push("site must be a short string");
  if (typeof body.sid !== "string" || !UUID.test(body.sid)) errors.push("sid must be a UUID");
  if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > MAX_EVENTS) {
    errors.push(`events must be a non-empty array of at most ${MAX_EVENTS}`);
    return { ok: false, errors };
  }
  body.events.forEach((event, i) => errors.push(...validateEvent(event).map((e) => `events[${i}]: ${e}`)));
  if (errors.length) return { ok: false, errors };

  const events = body.events as TelemetryEvent[];
  let droppedPath = 0;
  const kept = events
    .filter((e) => routesOf(e).every((r) => r === null || knownRoutes.has(r)))
    .map((e) => {
      if (e.type !== "pageview" || e.path === undefined || !matcher || matcher.match(e.path) === e.route) return e;
      droppedPath++;
      const { path: _, ...rest } = e;
      return rest;
    });
  return {
    ok: true,
    batch: { ...(body as unknown as EventBatch), events: kept },
    droppedUnknownRoute: events.length - kept.length,
    droppedPath,
  };
}

function validateEvent(event: unknown): string[] {
  if (!isObject(event)) return ["not an object"];
  const errors: string[] = [];
  if (!isInt(event.seq, 0, U32_MAX)) errors.push("seq must be a u32");
  if (!isInt(event.t, 0, U32_MAX)) errors.push("t must be a u32");
  if (!isTemplate(event.route)) errors.push("route must be a route template");
  if (!oneOf(event.type, EVENT_TYPES)) return [...errors, `unknown type ${String(event.type)}`];

  const type = event.type as TelemetryEvent["type"];
  const spec = PAYLOAD_KEYS[type];
  const allowed = new Set([...ENVELOPE_KEYS, ...spec.required, ...(spec.optional ?? [])]);
  const extra = Object.keys(event).filter((k) => !allowed.has(k));
  if (extra.length) errors.push(`unknown fields for ${type}: ${extra.join(", ")}`);
  const missing = spec.required.filter((k) => !(k in event));
  if (missing.length) errors.push(`missing fields for ${type}: ${missing.join(", ")}`);
  if (errors.length) return errors;

  switch (type) {
    case "pageview":
      if (event.prev_route !== null && !isTemplate(event.prev_route)) errors.push("prev_route must be a route template or null");
      if (!oneOf(event.nav_type, ["initial", "push", "pop"])) errors.push("bad nav_type");
      if ("path" in event && !isPath(event.path)) errors.push("path must be a pathname without query string or fragment");
      break;
    case "scroll":
      if (!isInt(event.depth_pct, 0, 100)) errors.push("depth_pct must be 0..100");
      break;
    case "hover":
      if (!isTemplate(event.target_route)) errors.push("target_route must be a route template");
      if (!isInt(event.dwell_ms, 0, U32_MAX)) errors.push("dwell_ms must be a u32");
      break;
    case "area":
      if (typeof event.group !== "string" || !GROUP_ID_PATTERN.test(event.group)) errors.push("group must be <label>:<4 hex>");
      if (!isInt(event.dwell_ms, 0, U32_MAX)) errors.push("dwell_ms must be a u32");
      break;
    case "form":
      if (!isTemplate(event.form) && !(typeof event.form === "string" && FORM_SLUG_PATTERN.test(event.form))) {
        errors.push("form must be a slug or a route template");
      }
      break;
    case "prefetch":
      if (!isTemplate(event.target_route)) errors.push("target_route must be a route template");
      if (!oneOf(event.source, ["counter", "graph", "ml", LEGACY_COUNTER_METHOD])) errors.push("bad source");
      if (!oneOf(event.rule, ["land", "scroll", "dwell", "area", "hover", "form"])) errors.push("bad rule");
      if ("via" in event && !oneOf(event.via, PREFETCH_VIAS)) errors.push("bad via");
      if (typeof event.p !== "number" || !(event.p >= 0 && event.p <= 1)) errors.push("p must be in 0..1");
      if ("bytes" in event && !isInt(event.bytes, 0, U32_MAX)) errors.push("bytes must be a u32");
      break;
    case "navigation":
      if (!isTemplate(event.to_route)) errors.push("to_route must be a route template");
      if ("requested_route" in event && !isTemplate(event.requested_route)) errors.push("requested_route must be a route template");
      if ("hard" in event && typeof event.hard !== "boolean") errors.push("hard must be a boolean");
      if (!oneOf(event.trigger, ["click", "key", "form", "back", "programmatic"])) errors.push("bad trigger");
      if (typeof event.was_prefetched !== "boolean") errors.push("was_prefetched must be a boolean");
      if (event.latency_ms !== null && !isInt(event.latency_ms, 0, U32_MAX)) errors.push("latency_ms must be a u32 or null");
      break;
  }
  return errors;
}

function routesOf(event: TelemetryEvent): (string | null)[] {
  switch (event.type) {
    case "pageview":
      return [event.route, event.prev_route];
    case "hover":
    case "prefetch":
      return [event.route, event.target_route];
    case "navigation":
      return event.requested_route === undefined ? [event.route, event.to_route] : [event.route, event.to_route, event.requested_route];
    case "form":
      return event.form.startsWith("/") ? [event.route, event.form] : [event.route];
    default:
      return [event.route];
  }
}

/**
 * Whether a batch comes from a deployment whose data is wanted: the host of its `Origin`, or when the browser sent none, of
 * its `X-Forwarded-Host` or `Host`, must be in `allowed`. No list allows every host.
 */
export function hostAllowed(headers: Record<string, string | string[] | undefined>, allowed: ReadonlySet<string> | undefined): boolean {
  if (!allowed) return true;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
  let host: string | undefined;
  const origin = first(headers.origin);
  if (origin) {
    try {
      host = new URL(origin).host;
    } catch {
      return false;
    }
  } else {
    host = first(headers["x-forwarded-host"]) ?? first(headers.host);
  }
  return host !== undefined && allowed.has(host.toLowerCase());
}

/** Device class replaces the user agent before storage. */
export function deviceClass(userAgent: string | undefined): "desktop" | "mobile" | "tablet" {
  const ua = userAgent ?? "";
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Android/i.test(ua)) return "mobile";
  return "desktop";
}
