import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { manifestPath, readManifest } from "../src/config";

describe("manifestPath", () => {
  test("uses the fallback when PP_MANIFEST is unset", () => {
    expect(manifestPath(undefined, "/app", "/demo/manifest.json")).toBe("/demo/manifest.json");
  });

  test("resolves a relative PP_MANIFEST from the current working directory", () => {
    expect(manifestPath("config/routes.json", "/app", "/demo/manifest.json")).toBe("/app/config/routes.json");
  });

  test("keeps an absolute PP_MANIFEST path", () => {
    expect(manifestPath("/etc/pp/routes.json", "/app", "/demo/manifest.json")).toBe("/etc/pp/routes.json");
  });
});

describe("readManifest", () => {
  test("reads a valid manifest", () => {
    const path = temporaryFile("manifest.json", JSON.stringify({ routes: ["/", "/products/[id]"] }));
    expect(readManifest(path)).toEqual({ routes: ["/", "/products/[id]"] });
  });

  test.each([
    ["invalid JSON", "{"],
    ["missing routes", JSON.stringify({})],
    ["invalid route", JSON.stringify({ routes: ["products"] })],
  ])("rejects %s at startup", (_name, contents) => {
    const path = temporaryFile("manifest.json", contents);
    expect(() => readManifest(path)).toThrow(/PP_MANIFEST/);
  });
});

function temporaryFile(name: string, contents: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "pp-server-")), name);
  writeFileSync(path, contents);
  return path;
}
