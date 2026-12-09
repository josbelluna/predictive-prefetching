#!/usr/bin/env node
// Committed, unlike dist/, so pnpm can link the command before the package is built.
import { runManifestCli } from "../dist/cli.js";

runManifestCli().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
