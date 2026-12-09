import data from "./catalog.json";
import { hashOf, title } from "./content";

/**
 * The shop mirrors the Google Merchandise Store of the public GA4 sample: its
 * pathnames (as `mapper ga4` maps them) and, on each page, the exits its
 * visitors took. Regenerate with `pnpm --filter pp-server mapper catalog
 * --events data/events/ga4 --site ga4`.
 */
/** `exits[pathname]` lists `[index into paths, kind]`, kind 1 for a button; see `SiteCatalog` in pp-core. */
const catalog: { paths: string[]; views: number[]; exits: Record<string, number[][]> } = data;

export interface Exit {
  href: string;
  label: string;
  /** Visitors mostly left without a link (add to cart, checkout steps): a button. */
  button: boolean;
}

export function exitsOf(pathname: string): Exit[] {
  return (catalog.exits[pathname] ?? []).map(([i, kind]) => {
    const href = catalog.paths[i!]!;
    return { href, label: labelOf(href), button: kind === 1 };
  });
}

/** Category pathnames, most viewed first. */
export function categories(limit = Infinity): string[] {
  return catalog.paths.filter((p) => p.startsWith("/shop/")).slice(0, limit);
}

/** Product pathnames, most viewed first. */
export function topProducts(limit: number): string[] {
  return catalog.paths.filter((p) => p.startsWith("/products/")).slice(0, limit);
}

const SECTIONS: Record<string, string> = {
  "/": "Home",
  "/shop": "Shop by brand",
  "/cart": "Cart",
  "/checkout/shipping": "Checkout: shipping",
  "/checkout/payment": "Checkout: payment",
  "/checkout/review": "Checkout: review",
};

export function labelOf(pathname: string): string {
  return SECTIONS[pathname] ?? title(pathname.slice(pathname.lastIndexOf("/") + 1));
}

export function priceOf(pathname: string): number {
  return (hashOf(pathname) % 60) + 4;
}
