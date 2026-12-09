import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { appendFile, mkdir, open, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Ga4Row, StoredEvent } from "pp-core";
import { isMapper, type EventBatch, type Mapper, type MapperMethod } from "pp-sdk";

/** One row per event, with the envelope copied on; no IP, and a device class instead of the user agent. */
export function toRows(batch: EventBatch, device: string, receivedAt: Date): StoredEvent[] {
  const received_at = receivedAt.toISOString();
  return batch.events.map((e) => ({ v: batch.v, site: batch.site, sid: batch.sid, device, received_at, ...e }));
}

/** Append rows to `<dir>/<date>.ndjson`. */
export async function appendRows(dir: string, rows: readonly StoredEvent[], date: Date): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${date.toISOString().slice(0, 10)}.ndjson`);
  await appendFile(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

/** Every stored row for `site` in `dir` (all `*.ndjson` files). Unparseable lines are skipped. */
export function readRows(dir: string, site: string): StoredEvent[] {
  if (!existsSync(dir)) return [];
  const rows: StoredEvent[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".ndjson")).sort()) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as StoredEvent;
        if (row.site === site) rows.push(row);
      } catch {
        // A partially written last line, for example after a crash.
      }
    }
  }
  return rows;
}

/**
 * Rows of a GA4 export: one file, or every export file in a directory. A file
 * is a JSON array (`bq query --format=json`) or newline-delimited JSON
 * (`bq extract`, the console's JSONL download), optionally gzipped.
 */
export function* readGa4Export(path: string): Generator<Ga4Row> {
  if (!existsSync(path)) throw new Error(`${path} does not exist; export it with packages/pp-server/sql/ga4-export.sql`);
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((f) => /\.(json|ndjson|jsonl)(\.gz)?$/.test(f))
        .sort()
        .map((f) => join(path, f))
    : [path];
  for (const file of files) {
    const buffer = readFileSync(file);
    const text = (file.endsWith(".gz") ? gunzipSync(buffer) : buffer).toString("utf8");
    if (text.trimStart().startsWith("[")) {
      yield* JSON.parse(text) as Ga4Row[];
      continue;
    }
    for (const line of text.split("\n")) {
      if (line.trim()) yield JSON.parse(line) as Ga4Row;
    }
  }
}

/** `<mapsDir>/<site>/mapper.<method>.json`. */
export function mapperPath(mapsDir: string, site: string, method: MapperMethod): string {
  return join(mapsDir, site, `mapper.${method}.json`);
}

/** The site's mapper of one method; for the counter, the v0.3 `mapper.json` when no `mapper.counter.json` exists yet. */
export function readSiteMapper(mapsDir: string, site: string, method: MapperMethod): Mapper | undefined {
  const path = mapperPath(mapsDir, site, method);
  if (method === "counter" && !existsSync(path)) return readMapper(join(mapsDir, site, "mapper.json"));
  return readMapper(path);
}

export function readMapper(path: string): Mapper | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isMapper(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function writeMapper(path: string, mapper: Mapper): Promise<void> {
  await writeJson(path, mapper);
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

/** Written in chunks, since a large export joined into one string exceeds V8's maximum string length. */
export async function writeNdjson(path: string, rows: readonly unknown[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, "w");
  try {
    for (let i = 0; i < rows.length; i += NDJSON_CHUNK_ROWS) {
      await file.write(rows.slice(i, i + NDJSON_CHUNK_ROWS).map((r) => JSON.stringify(r) + "\n").join(""));
    }
  } finally {
    await file.close();
  }
}

const NDJSON_CHUNK_ROWS = 10_000;

/**
 * Rows split over `<base>-0001.ndjson`, `<base>-0002.ndjson`, ..., at most
 * `rowsPerFile` each, so no file is too large for `readRows` to read as one
 * string. Files left from an earlier run with the same base are removed first.
 */
export async function writeNdjsonShards(base: string, rows: readonly unknown[], rowsPerFile = 250_000): Promise<string[]> {
  const dir = dirname(base);
  const prefix = `${basename(base)}-`;
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      if (name === `${basename(base)}.ndjson` || (name.startsWith(prefix) && /^\d{4}\.ndjson$/.test(name.slice(prefix.length)))) {
        await rm(join(dir, name));
      }
    }
  }
  const paths: string[] = [];
  for (let i = 0; i * rowsPerFile < Math.max(rows.length, 1); i++) {
    const path = `${base}-${String(i + 1).padStart(4, "0")}.ndjson`;
    await writeNdjson(path, rows.slice(i * rowsPerFile, (i + 1) * rowsPerFile));
    paths.push(path);
  }
  return paths;
}
