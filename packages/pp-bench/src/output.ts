import { existsSync } from "node:fs";

/** The per-session results file that goes with a summary. */
export function sessionsPath(out: string): string {
  return out.replace(/\.json$/, "") + ".sessions.ndjson";
}

/**
 * `out` when neither it nor its sessions file exists, or else the first free
 * `<name>.v2.json`, `<name>.v3.json`, ..., so a rerun never replaces old results.
 */
export function versionedPath(out: string, exists: (path: string) => boolean = existsSync): string {
  const free = (p: string) => !exists(p) && !exists(sessionsPath(p));
  if (free(out)) return out;
  const base = out.replace(/\.json$/, "").replace(/\.v\d+$/, "");
  for (let v = 2; ; v++) {
    const candidate = `${base}.v${v}.json`;
    if (free(candidate)) return candidate;
  }
}
