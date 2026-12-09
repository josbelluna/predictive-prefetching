import { MAX_HISTORY, type MapperRule } from "../mapper";
import type { Route } from "../telemetry/schema";

const STORAGE_KEY = "pp:history";

interface StoredHistory {
  /** Templates of the session's last page views, the current one last. */
  routes: Route[];
  /** Pathname of the current page view, so a reload is not counted as a new one. */
  pathname: string;
}

/**
 * The templates of the tab session's recent page views.
 * Kept in `sessionStorage` so full page loads keep their history.
 */
export class RouteHistory {
  private state: StoredHistory;

  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined) {
    this.state = (storage && readStored(storage)) ?? { routes: [], pathname: "" };
  }

  /** Record a page view and return the templates of the page views before it, most recent last. */
  enter(pathname: string, route: Route | undefined): Route[] {
    if (pathname === this.state.pathname) return (route === undefined ? this.state.routes : this.state.routes.slice(0, -1)).slice(-MAX_HISTORY);
    const previous = this.state.routes;
    this.state = { routes: route === undefined ? previous : [...previous, route].slice(-(MAX_HISTORY + 1)), pathname };
    this.persist();
    return previous.slice(-MAX_HISTORY);
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Storage can be full or blocked; keep the in-memory history.
    }
  }
}

/**
 * For each condition, the rule with the longest `after` that is a suffix of
 * `history`, in mapper order. A rule with no targets still wins, which turns
 * off the shorter rules for that condition.
 */
export function matchingRules(rules: readonly MapperRule[], history: readonly Route[]): MapperRule[] {
  const best = new Map<string, MapperRule>();
  for (const rule of rules) {
    const after = rule.after ?? [];
    if (!isSuffix(after, history)) continue;
    const key = JSON.stringify(rule.when);
    const current = best.get(key);
    if (!current || (current.after ?? []).length < after.length) best.set(key, rule);
  }
  const chosen = new Set(best.values());
  return rules.filter((rule) => chosen.has(rule));
}

function isSuffix(after: readonly Route[], history: readonly Route[]): boolean {
  if (after.length > history.length) return false;
  const offset = history.length - after.length;
  return after.every((route, i) => history[offset + i] === route);
}

function readStored(storage: Pick<Storage, "getItem">): StoredHistory | undefined {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<StoredHistory>;
    if (Array.isArray(parsed.routes) && parsed.routes.every((r) => typeof r === "string") && typeof parsed.pathname === "string") {
      return { routes: parsed.routes, pathname: parsed.pathname };
    }
  } catch {
    // Unreadable history starts empty.
  }
  return undefined;
}
