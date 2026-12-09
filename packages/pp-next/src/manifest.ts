import { readdir, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RouteManifest } from "pp-sdk";

const PAGE_ENTRY = /^page\.(?:[cm]?[jt]sx?)$/;

/** Deterministically derive public route templates from App Router page files. */
export async function generateRouteManifest(appDir: string): Promise<RouteManifest> {
  const pages: string[][] = [];
  await collectPages(path.resolve(appDir), [], pages);
  const routes = [...new Set(pages.map(routeFromSegments))].sort(compareRoutes);
  return { routes };
}

/** Generate and write a RouteManifest as formatted JSON. */
export async function writeRouteManifest(appDir: string, output: string): Promise<RouteManifest> {
  const manifest = await generateRouteManifest(appDir);
  const destination = path.resolve(output);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

async function collectPages(directory: string, segments: string[], pages: string[][]): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isFile() && PAGE_ENTRY.test(entry.name)) {
      pages.push(segments);
      continue;
    }
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    await collectPages(path.join(directory, entry.name), [...segments, entry.name], pages);
  }
}

function routeFromSegments(filesystemSegments: string[]): string {
  const route: string[] = [];
  for (const raw of filesystemSegments) {
    if (raw.startsWith("@") || /^\([^)]*\)$/.test(raw)) continue;
    let segment = raw;
    if (segment.startsWith("(...)")) {
      route.length = 0;
      segment = segment.slice(5);
    } else {
      while (segment.startsWith("(..)")) {
        route.pop();
        segment = segment.slice(4);
      }
      if (segment.startsWith("(.)")) segment = segment.slice(3);
    }
    if (segment) route.push(segment);
  }
  return route.length === 0 ? "/" : `/${route.join("/")}`;
}

function compareRoutes(a: string, b: string): number {
  return a.localeCompare(b, "en");
}
