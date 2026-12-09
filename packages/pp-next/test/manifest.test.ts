import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifestArgs } from "../src/cli";
import { generateRouteManifest, writeRouteManifest } from "../src/manifest";

let root: string | undefined;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe("route manifest generation", () => {
  it("maps App Router filesystem shapes to deterministic public templates", async () => {
    root = await mkdtemp(path.join(tmpdir(), "pp-next-"));
    const app = path.join(root, "app");
    await Promise.all([
      page(app, "(marketing)/page.tsx"),
      page(app, "(marketing)/about/page.ts"),
      page(app, "products/[id]/page.jsx"),
      page(app, "docs/[...slug]/page.js"),
      page(app, "optional/[[...parts]]/page.mjs"),
      page(app, "@modal/(.)login/page.tsx"),
      page(app, "feed/(..)photo/[id]/page.tsx"),
      page(app, "a/b/(..)(..)root/page.tsx"),
      page(app, "deep/(...)settings/page.tsx"),
      page(app, "_private/page.tsx"),
      file(app, "api/route.ts"),
      file(app, "products/[id]/opengraph-image.tsx"),
    ]);

    await expect(generateRouteManifest(app)).resolves.toEqual({
      routes: [
        "/",
        "/about",
        "/docs/[...slug]",
        "/login",
        "/optional/[[...parts]]",
        "/photo/[id]",
        "/products/[id]",
        "/root",
        "/settings",
      ],
    });
  });

  it("writes RouteManifest JSON and creates the output directory", async () => {
    root = await mkdtemp(path.join(tmpdir(), "pp-next-"));
    const app = path.join(root, "src/app");
    await page(app, "page.tsx");
    const output = path.join(root, "generated/routes.json");

    await writeRouteManifest(app, output);

    expect(JSON.parse(await readFile(output, "utf8"))).toEqual({ routes: ["/"] });
  });

  it("accepts app directory and output CLI arguments", () => {
    expect(parseManifestArgs(["--app-dir", "src/app", "--output", "generated/routes.json"])).toEqual({
      appDir: "src/app",
      output: "generated/routes.json",
    });
  });
});

async function page(app: string, relative: string): Promise<void> {
  await file(app, relative);
}

async function file(app: string, relative: string): Promise<void> {
  const destination = path.join(app, relative);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, "", "utf8");
}
