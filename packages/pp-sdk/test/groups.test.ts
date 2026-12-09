import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GROUP_ID_PATTERN, LinkGroups } from "../src/telemetry/groups";
import { compileManifest } from "../src/telemetry/manifest";
import { manifest, pointer, resetPage, settle, startTelemetry, type Harness } from "./helpers";

const PAGE = `
  <header><nav><a href="/">Home</a><a href="/docs">Docs</a></nav></header>
  <main>
    <h1 id="title">Products</h1>
    <div id="grid">
      <div class="card"><a href="/products/1"><img alt=""></a><a href="/products/1">One</a></div>
      <div class="card" id="card2"><a href="/products/2">Two</a></div>
    </div>
  </main>
  <p><a href="/cart" id="lonely">Cart</a></p>
  <aside><a href="/docs/a/b">A</a><a href="/docs/c/d">C</a></aside>
`;

function groupsFor(html: string): LinkGroups {
  document.body.innerHTML = html;
  return new LinkGroups(document, compileManifest(manifest));
}

const $ = (selector: string) => document.querySelector(selector)!;

beforeEach(() => resetPage("/"));

describe("LinkGroups", () => {
  test("finds the navbar, the product grid, and the sidebar", () => {
    const groups = groupsFor(PAGE);
    const byLabel = Object.fromEntries(groups.all().map((g) => [g.id.split(":")[0], g]));
    expect(Object.keys(byLabel).sort()).toEqual(["aside", "main", "nav"]);
    expect(byLabel.nav!.routes).toEqual(["/", "/docs"]);
    expect(byLabel.main!.routes).toEqual(["/products/[id]"]);
    expect(byLabel.main!.container).toBe($("#grid"));
    expect(byLabel.aside!.routes).toEqual(["/docs/[section]/[page]"]);
    for (const g of groups.all()) expect(g.id).toMatch(GROUP_ID_PATTERN);
  });

  test("IDs depend on templates only, so other product IDs give the same group", () => {
    const a = groupsFor(PAGE).groupOf($("#card2 a"))!.id;
    const b = groupsFor(PAGE.replaceAll("/products/1", "/products/77").replaceAll("/products/2", "/products/88")).groupOf($("#card2 a"))!.id;
    expect(b).toBe(a);
  });

  test("a link with no related links nearby has no group; pointers anywhere in a container find it", () => {
    const groups = groupsFor(PAGE);
    expect(groups.groupOf($("#lonely"))).toBeUndefined();
    expect(groups.groupOf($("#card2"))?.container).toBe($("#grid"));
    expect(groups.groupOf($("#title"))).toBeUndefined();
  });

  test("data-pp-zone names the group when it is a plain slug", () => {
    const groups = groupsFor(`<div data-pp-zone="Sidebar"><a href="/docs/a/b">A</a></div><div data-pp-zone="jane.doe@example.com"><a href="/">x</a></div>`);
    const ids = groups.all().map((g) => g.id.split(":")[0]).sort();
    expect(ids).toEqual(["section", "sidebar"]);
  });

  test("pages without landmarks group links by their nearest shared parent", () => {
    const groups = groupsFor(`<div><ul id="list"><li><a href="/">x</a></li><li><a href="/cart">y</a></li></ul></div>`);
    expect(groups.all()).toEqual([expect.objectContaining({ container: $("#list"), routes: ["/", "/cart"] })]);
    expect(groups.all()[0]!.id).toMatch(/^section:/);
  });
});

describe("area telemetry", () => {
  let h: Harness;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    h?.pp.stop();
    vi.useRealTimers();
  });

  test("resting in a group emits an area event with the dwell; quick passes do not", async () => {
    document.body.innerHTML = PAGE;
    h = startTelemetry();
    await settle();
    const navId = new LinkGroups(document, compileManifest(manifest)).groupOf($("nav a"))!.id;

    pointer("pointerover", $("nav a"));
    await settle(400);
    pointer("pointerover", $("#title"));
    expect(h.ofType("area")).toEqual([expect.objectContaining({ group: navId, dwell_ms: 400, route: "/" })]);

    pointer("pointerover", $("#card2 a"));
    await settle(50);
    pointer("pointerover", $("#title"));
    expect(h.ofType("area")).toHaveLength(1);
  });

  test("moving within a group does not end the rest; the route change does", async () => {
    document.body.innerHTML = PAGE;
    h = startTelemetry();
    await settle();
    pointer("pointerover", $("aside a"));
    await settle(200);
    pointer("pointerover", $("aside a:last-child"));
    await settle(200);
    h.pp.notifyRouteChange("/docs");
    expect(h.ofType("area")).toEqual([expect.objectContaining({ dwell_ms: 400, route: "/" })]);
  });

  test("touch pointers are ignored", async () => {
    document.body.innerHTML = PAGE;
    h = startTelemetry();
    await settle();
    pointer("pointerover", $("nav a"), { pointerType: "touch" });
    await settle(400);
    pointer("pointerover", $("#title"));
    expect(h.ofType("area")).toHaveLength(0);
  });
});
