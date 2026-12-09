import type { RouteMatcher } from "./manifest";
import type { Route } from "./schema";

/**
 * Link groups: the "areas" of a page, such as a navbar, a sidebar, or a
 * product grid. Telemetry and the executor both use
 * this module, so they always agree on group IDs.
 */
export interface LinkGroup {
  /** `<label>:<hash>`, for example `nav:3f2a`. */
  id: string;
  container: Element;
  /** Sorted, unique route templates of the group's links. */
  routes: Route[];
}

const LANDMARKS = "header, nav, aside, main, footer";
const ZONE_ATTRIBUTE = "data-pp-zone";
const LINK_SELECTOR = "a[href], area[href]";
export const GROUP_ID_PATTERN = /^[a-z0-9-]{1,32}:[0-9a-f]{4}$/;
const LABEL_PATTERN = /^[a-z0-9-]{1,32}$/;

export class LinkGroups {
  private groups = new Map<Element, LinkGroup>();
  private scanned = false;

  constructor(
    private readonly doc: Document,
    private readonly matcher: RouteMatcher,
  ) {}

  /** Forget everything; the next lookup rescans the page. Call on route changes. */
  reset(): void {
    this.groups = new Map();
    this.scanned = false;
  }

  /** The group whose container holds `target`, if any. */
  groupOf(target: EventTarget | null): LinkGroup | undefined {
    this.ensureScanned();
    const node = target as Node | null;
    let el: Element | null = node && node.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
    while (el && el !== this.doc.body && el !== this.doc.documentElement) {
      const group = this.groups.get(el);
      if (group) return group;
      el = el.parentElement;
    }
    return undefined;
  }

  all(): LinkGroup[] {
    this.ensureScanned();
    return [...this.groups.values()];
  }

  private ensureScanned(): void {
    if (this.scanned) return;
    this.scanned = true;
    const links: { anchor: Element; pathname: string; route: Route }[] = [];
    for (const anchor of this.doc.querySelectorAll(LINK_SELECTOR)) {
      const resolved = this.resolve(anchor);
      if (!resolved) continue;
      links.push({ anchor, ...resolved });
    }
    // Distinct internal pathnames under each ancestor, built bottom-up from the links.
    const pathnames = new Map<Element, Set<string>>();
    for (const link of links) {
      for (let el = link.anchor.parentElement; el && el !== this.doc.body && el !== this.doc.documentElement; el = el.parentElement) {
        let set = pathnames.get(el);
        if (!set) pathnames.set(el, (set = new Set()));
        set.add(link.pathname);
      }
    }
    const members = new Map<Element, Set<Route>>();
    for (const link of links) {
      const container = this.containerFor(link.anchor, pathnames);
      if (!container) continue;
      let routes = members.get(container);
      if (!routes) members.set(container, (routes = new Set()));
      routes.add(link.route);
    }
    for (const [container, set] of members) {
      const routes = [...set].sort();
      this.groups.set(container, { id: groupId(labelFor(container), routes), container, routes });
    }
  }

  /** First ancestor that is a zone or landmark, or that holds links to at least two pathnames. */
  private containerFor(anchor: Element, pathnames: Map<Element, Set<string>>): Element | undefined {
    for (let el = anchor.parentElement; el && el !== this.doc.body && el !== this.doc.documentElement; el = el.parentElement) {
      if (el.hasAttribute(ZONE_ATTRIBUTE) || el.matches(LANDMARKS)) return el;
      if ((pathnames.get(el)?.size ?? 0) >= 2) return el;
    }
    return undefined;
  }

  private resolve(anchor: Element): { pathname: string; route: Route } | undefined {
    if (anchor.hasAttribute("download")) return undefined;
    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("#")) return undefined;
    const pathname = this.matcher.resolve(href, this.doc.baseURI);
    if (pathname === undefined) return undefined;
    const route = this.matcher.match(pathname);
    return route === undefined ? undefined : { pathname, route };
  }
}

/** The ID of a group with this label and these link templates. */
export function groupId(label: string, routes: readonly Route[]): string {
  return `${label}:${hash16([...new Set(routes)].sort().join("\n"))}`;
}

/** A developer-set `data-pp-zone` if it is a plain slug, else the closest landmark, else `section`. */
function labelFor(container: Element): string {
  const zone = container.closest(`[${ZONE_ATTRIBUTE}]`)?.getAttribute(ZONE_ATTRIBUTE)?.trim().toLowerCase();
  if (zone && LABEL_PATTERN.test(zone)) return zone;
  return container.closest(LANDMARKS)?.tagName.toLowerCase() ?? "section";
}

/** 16-bit FNV-1a, as 4 hex characters. Unsalted, so every session produces the same IDs. */
function hash16(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (((h >>> 16) ^ h) & 0xffff).toString(16).padStart(4, "0");
}
