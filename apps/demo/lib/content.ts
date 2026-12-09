export const DOC_SECTIONS = ["getting-started", "routing", "data-fetching", "caching", "deploying"];
export const DOC_PAGES = ["overview", "installation", "configuration", "api-reference", "examples", "faq", "troubleshooting", "migration"];
export const NEWS_CATEGORIES = [
  "frontpage", "news", "tech", "local", "opinion", "on-air", "misc", "weather", "health",
  "living", "business", "sports", "summary", "bbs", "travel", "msn-news", "msn-sports",
];
export const CHECKOUT_STEPS = ["shipping", "payment", "review"] as const;
export type CheckoutStep = (typeof CHECKOUT_STEPS)[number];

export const title = (slug: string) => slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function seeded(seed: number) {
  let s = seed >>> 0 || 1;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

export const hashOf = (str: string) => [...str].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

const WORDS = "prefetch route latency cache intent cursor scroll context table predictor budget telemetry".split(" ");

/** `n` paragraphs of deterministic filler, so pages are long enough to scroll. */
export function filler(seed: number, n: number): string[] {
  const rnd = seeded(seed);
  return Array.from({ length: n }, () => `${Array.from({ length: 60 }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(" ")}.`);
}

/** The checkout step after `step`; `undefined` after the last one. */
export function nextCheckoutStep(step: CheckoutStep): CheckoutStep | undefined {
  return CHECKOUT_STEPS[CHECKOUT_STEPS.indexOf(step) + 1];
}

/** Server latency, so prefetched pages visibly arrive faster than the others. */
export async function serverDelay(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150 + Math.random() * 250));
}
