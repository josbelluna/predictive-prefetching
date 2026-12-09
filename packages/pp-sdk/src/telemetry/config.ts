import { EXPERIMENT_ARMS as ARMS, type Mode, type SiteConfig } from "./schema";
import type { Session } from "./session";

const MODES: readonly Mode[] = ["off", "mapper"];

export function isSiteConfig(value: unknown): value is SiteConfig {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.arm === "string" &&
    (ARMS as readonly string[]).includes(c.arm) &&
    typeof c.learning_enabled === "boolean" &&
    typeof c.mode === "string" &&
    (MODES as readonly string[]).includes(c.mode) &&
    typeof c.telemetry_sample_rate === "number" &&
    Number.isFinite(c.telemetry_sample_rate) &&
    c.telemetry_sample_rate >= 0 &&
    c.telemetry_sample_rate <= 1 &&
    (c.mapper_url === null || typeof c.mapper_url === "string")
  );
}

/** `GET /v1/config?site=<id>&sid=<sid>`. Resolves `undefined` on any failure. */
export async function fetchConfig(
  url: string,
  fetchImpl: typeof fetch | undefined,
  timeoutMs: number,
): Promise<SiteConfig | undefined> {
  if (!fetchImpl) return undefined;
  const controller = typeof AbortController === "function" ? new AbortController() : undefined;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { credentials: "same-origin", signal: controller?.signal ?? null });
    if (!res.ok) return undefined;
    const body: unknown = await res.json();
    return isSiteConfig(body) ? body : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decide once per session whether its telemetry is uploaded, so a session is
 * either fully in the sample or fully out of it.
 */
export function sampleSession(session: Session, rate: number, random: () => number): boolean {
  if (!(rate > 0)) return false;
  if (rate >= 1) return true;
  const existing = session.sampled;
  if (existing !== undefined) return existing;
  const sampled = random() < rate;
  session.sampled = sampled;
  return sampled;
}
