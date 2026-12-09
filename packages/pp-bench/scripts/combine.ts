// Combine per-arm bench runs into one summary file, with latency saved against the `off` run.
// Usage: tsx scripts/combine.ts <out.json> <off.sessions.ndjson> <arm.sessions.ndjson>...
import { readFileSync, writeFileSync } from "node:fs";
import { attachLatencySaved, summarize, type ArmSummary, type SessionResult } from "../src/stats";

type Row = SessionResult & { arm: string; network: string };

const [out, ...files] = process.argv.slice(2);
if (!out || files.length === 0) throw new Error("usage: combine.ts <out.json> <off.sessions.ndjson> <arm.sessions.ndjson>...");
const rows: Row[] = files.flatMap((f) =>
  readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Row),
);
const groups = new Map<string, Row[]>();
for (const r of rows) {
  const key = `${r.network}\t${r.arm}`;
  groups.set(key, [...(groups.get(key) ?? []), r]);
}
const summaries: ArmSummary[] = [];
for (const [key, sessions] of groups) {
  const [network, arm] = key.split("\t") as [string, string];
  const summary = summarize(arm, network, sessions);
  const off = groups.get(`${network}\toff`);
  if (off && arm !== "off") attachLatencySaved(summary, off, sessions);
  summaries.push(summary);
}
writeFileSync(out, JSON.stringify({ sources: files, summaries }, null, 2) + "\n");
console.log(`Wrote ${out}: ${summaries.length} summaries`);
