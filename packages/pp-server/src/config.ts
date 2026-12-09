import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { compileManifest, type RouteManifest } from "pp-sdk";

export function manifestPath(value: string | undefined, cwd: string, fallback: string): string {
  if (value === undefined || value === "") return fallback;
  return isAbsolute(value) ? value : resolve(cwd, value);
}

/** Read and validate the route manifest before the HTTP server starts. */
export function readManifest(path: string): RouteManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Unable to read PP_MANIFEST at ${path}`, { cause: error });
  }

  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { routes?: unknown }).routes)) {
    throw new TypeError(`Invalid PP_MANIFEST at ${path}: expected an object with a routes array`);
  }

  const manifest = parsed as RouteManifest;
  try {
    compileManifest(manifest);
  } catch (error) {
    throw new TypeError(`Invalid PP_MANIFEST at ${path}`, { cause: error });
  }
  return manifest;
}
