#!/usr/bin/env node

import { fileURLToPath } from "node:url";
import { writeRouteManifest } from "./manifest";

export interface ManifestCliOptions {
  appDir: string;
  output: string;
}

export function parseManifestArgs(argv: string[]): ManifestCliOptions {
  let appDir = "app";
  let output = "route-manifest.json";
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--app-dir" || arg === "-a") appDir = requiredValue(argv, ++index, arg);
    else if (arg === "--output" || arg === "-o") output = requiredValue(argv, ++index, arg);
    else if (arg === "--help" || arg === "-h") throw new HelpRequested();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { appDir, output };
}

export async function runManifestCli(argv = process.argv.slice(2)): Promise<void> {
  try {
    const { appDir, output } = parseManifestArgs(argv);
    const manifest = await writeRouteManifest(appDir, output);
    process.stdout.write(`Wrote ${manifest.routes.length} routes to ${output}\n`);
  } catch (error) {
    if (error instanceof HelpRequested) {
      process.stdout.write(usage);
      return;
    }
    throw error;
  }
}

function requiredValue(argv: string[], index: number, option: string): string {
  const value = argv[index];
  if (!value || value.startsWith("-")) throw new Error(`${option} requires a value`);
  return value;
}

class HelpRequested extends Error {}

const usage = `Usage: pp-next-manifest [options]

Options:
  -a, --app-dir <path>  App Router directory (default: app)
  -o, --output <path>   Manifest JSON output (default: route-manifest.json)
  -h, --help            Show this help
`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runManifestCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
