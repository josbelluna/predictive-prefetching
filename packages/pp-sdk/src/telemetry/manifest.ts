import type { Route } from "./schema";

/** The site's route templates, matching its Next.js `app/` directory. */
export interface RouteManifest {
  routes: Route[];
}

export interface RouteMatcher {
  /** Most specific template for a normalized pathname, or `undefined` if none matches. */
  match(pathname: string): Route | undefined;
  /**
   * Resolve an href (absolute, or relative to `base`) to a normalized pathname.
   * Returns `undefined` for other origins, non-HTTP schemes, or paths outside `basePath`.
   */
  resolve(href: string, base: string | URL): string | undefined;
}

export interface MatcherOptions {
  /** Prefix stripped before matching, as in Next.js `basePath`. */
  basePath?: string;
}

const enum SegmentKind {
  OptionalCatchAll = 0,
  CatchAll = 1,
  Dynamic = 2,
  Static = 3,
}

interface Segment {
  kind: SegmentKind;
  value: string;
}

interface CompiledRoute {
  template: Route;
  segments: Segment[];
  order: number;
}

const CACHE_LIMIT = 512;

export function compileManifest(manifest: RouteManifest, options: MatcherOptions = {}): RouteMatcher {
  const routes = manifest.routes.map((template, order) => {
    if (typeof template !== "string" || !template.startsWith("/")) {
      throw new TypeError(`Route template ${JSON.stringify(template)} must be a string starting with "/"`);
    }
    return { template, segments: parseTemplate(template), order };
  });
  const basePath = trimTrailingSlash(options.basePath ?? "");
  const cache = new Map<string, Route | undefined>();

  return {
    match(pathname) {
      if (cache.has(pathname)) return cache.get(pathname);
      const id = matchPath(routes, splitPath(pathname));
      if (cache.size >= CACHE_LIMIT) cache.clear();
      cache.set(pathname, id);
      return id;
    },
    resolve(href, base) {
      let url: URL;
      try {
        url = new URL(href, base);
      } catch {
        return undefined;
      }
      const baseOrigin = new URL(base).origin;
      if (url.origin !== baseOrigin || (url.protocol !== "http:" && url.protocol !== "https:")) {
        return undefined;
      }
      let path = url.pathname;
      if (basePath) {
        if (path !== basePath && !path.startsWith(basePath + "/")) return undefined;
        path = path.slice(basePath.length);
      }
      return normalizePathname(path);
    },
  };
}

/**
 * Values of a template's dynamic segments in `pathname`, by name (`[id]` is
 * `id`, `[...slug]` is `slug`), still URL-encoded; a catch-all keeps its
 * slashes. `undefined` when the pathname does not fit the template.
 */
export function templateParams(template: Route, pathname: string): Record<string, string> | undefined {
  const parts = normalizePathname(pathname).split("/").filter((s) => s.length > 0);
  const params: Record<string, string> = {};
  const segments = parseTemplate(template);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.kind === SegmentKind.CatchAll || seg.kind === SegmentKind.OptionalCatchAll) {
      if (seg.kind === SegmentKind.CatchAll && parts.length <= i) return undefined;
      if (parts.length > i) params[paramName(seg.value)] = parts.slice(i).join("/");
      return params;
    }
    const part = parts[i];
    if (part === undefined) return undefined;
    if (seg.kind === SegmentKind.Static) {
      if (safeDecode(part) !== seg.value) return undefined;
    } else {
      params[paramName(seg.value)] = part;
    }
  }
  return segments.length === parts.length ? params : undefined;
}

/** The pathname for `template` with its dynamic segments filled from `params`; `undefined` if one is missing. */
export function fillTemplate(template: Route, params: Readonly<Record<string, string>>): string | undefined {
  const out: string[] = [];
  for (const seg of parseTemplate(template)) {
    if (seg.kind === SegmentKind.Static) {
      out.push(seg.value);
      continue;
    }
    const value = params[paramName(seg.value)];
    if (value) out.push(value);
    else if (seg.kind !== SegmentKind.OptionalCatchAll) return undefined;
  }
  return "/" + out.join("/");
}

/** `[id]`, `[...slug]`, and `[[...slug]]` name `id` and `slug`. */
function paramName(segment: string): string {
  return segment.replace(/^\[+(\.\.\.)?/, "").replace(/\]+$/, "");
}

/** Collapse repeated slashes and drop a trailing slash (except for the root). */
export function normalizePathname(pathname: string): string {
  const collapsed = ("/" + pathname).replace(/\/{2,}/g, "/");
  return collapsed.length > 1 ? trimTrailingSlash(collapsed) : "/";
}

function trimTrailingSlash(path: string): string {
  return path.endsWith("/") ? path.slice(0, -1) : path;
}

function splitPath(pathname: string): string[] {
  return normalizePathname(pathname)
    .split("/")
    .filter((s) => s.length > 0)
    .map(safeDecode);
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseTemplate(template: string): Segment[] {
  return template
    .split("/")
    .filter((s) => s.length > 0)
    // Route groups `(name)` and parallel-route slots `@name` do not appear in URLs.
    .filter((s) => !(s.startsWith("(") && s.endsWith(")")) && !s.startsWith("@"))
    .map((s): Segment => {
      if (s.startsWith("[[...") && s.endsWith("]]")) return { kind: SegmentKind.OptionalCatchAll, value: s };
      if (s.startsWith("[...") && s.endsWith("]")) return { kind: SegmentKind.CatchAll, value: s };
      if (s.startsWith("[") && s.endsWith("]")) return { kind: SegmentKind.Dynamic, value: s };
      return { kind: SegmentKind.Static, value: s };
    });
}

function matches(route: CompiledRoute, parts: string[]): boolean {
  const { segments } = route;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    switch (seg.kind) {
      case SegmentKind.OptionalCatchAll:
        return true;
      case SegmentKind.CatchAll:
        return parts.length > i;
      case SegmentKind.Dynamic:
        if (i >= parts.length) return false;
        break;
      case SegmentKind.Static:
        if (parts[i] !== seg.value) return false;
        break;
    }
  }
  return segments.length === parts.length;
}

/**
 * Among all matching templates, prefer the most specific one: compare segment
 * kinds left to right (static > dynamic > catch-all > optional catch-all), then
 * manifest order.
 */
function matchPath(routes: CompiledRoute[], parts: string[]): Route | undefined {
  let best: CompiledRoute | undefined;
  for (const route of routes) {
    if (!matches(route, parts)) continue;
    if (!best || compareSpecificity(route, best) > 0) best = route;
  }
  return best?.template;
}

// A template that ends exactly here beats an optional catch-all that matches nothing.
const ENDED = 0.5;

function compareSpecificity(a: CompiledRoute, b: CompiledRoute): number {
  const n = Math.max(a.segments.length, b.segments.length);
  for (let i = 0; i < n; i++) {
    const ka = a.segments[i]?.kind ?? ENDED;
    const kb = b.segments[i]?.kind ?? ENDED;
    if (ka !== kb) return ka - kb;
  }
  return b.order - a.order;
}
