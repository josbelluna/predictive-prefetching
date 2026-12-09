import { describe, expect, test } from "vitest";
import { compileManifest, fillTemplate, normalizePathname, templateParams } from "../src/telemetry/manifest";

const matcher = compileManifest({
  routes: [
    "/",
    "/docs/[section]/[page]",
    "/docs/getting-started/[page]",
    "/docs/[...slug]",
    "/shop/[[...filters]]",
    "/shop",
    "/(marketing)/about",
    "/products/[id]",
    "/products/new",
  ],
});

describe("compileManifest", () => {
  test.each([
    ["/", "/"],
    ["/docs/api/fetch", "/docs/[section]/[page]"],
    ["/docs/getting-started/install", "/docs/getting-started/[page]"],
    ["/docs/a", "/docs/[...slug]"],
    ["/docs/a/b/c", "/docs/[...slug]"],
    ["/shop", "/shop"],
    ["/shop/red/large", "/shop/[[...filters]]"],
    ["/about", "/(marketing)/about"],
    ["/products/42", "/products/[id]"],
    ["/products/new", "/products/new"],
    ["/products/caf%C3%A9", "/products/[id]"],
  ])("%s -> %s", (path, template) => {
    expect(matcher.match(path)).toBe(template);
  });

  test("unknown paths do not match", () => {
    expect(matcher.match("/nope")).toBeUndefined();
    expect(matcher.match("/products/1/reviews")).toBeUndefined();
  });

  test("rejects templates that are not absolute paths", () => {
    expect(() => compileManifest({ routes: ["products/[id]"] })).toThrow(TypeError);
  });

  test("resolve strips origin, query and fragment and rejects other origins", () => {
    const base = "https://shop.test/docs/a/b";
    expect(matcher.resolve("/products/1?ref=home#top", base)).toBe("/products/1");
    expect(matcher.resolve("../x/", base)).toBe("/docs/x");
    expect(matcher.resolve("https://shop.test//cart//", base)).toBe("/cart");
    expect(matcher.resolve("https://evil.test/cart", base)).toBeUndefined();
    expect(matcher.resolve("mailto:a@b.c", base)).toBeUndefined();
    expect(matcher.resolve("javascript:void(0)", base)).toBeUndefined();
  });

  test("basePath is stripped and required", () => {
    const m = compileManifest({ routes: ["/"] }, { basePath: "/app/" });
    expect(m.resolve("/app", "https://x.test/")).toBe("/");
    expect(m.resolve("/app/", "https://x.test/")).toBe("/");
    expect(m.resolve("/other", "https://x.test/")).toBeUndefined();
    expect(m.resolve("/application", "https://x.test/")).toBeUndefined();
  });
});

describe("normalizePathname", () => {
  test.each([
    ["", "/"],
    ["/", "/"],
    ["//a//b/", "/a/b"],
    ["a/b", "/a/b"],
  ])("%j -> %j", (input, output) => {
    expect(normalizePathname(input)).toBe(output);
  });
});

describe("templateParams and fillTemplate", () => {
  test("read a pathname's dynamic segments, still encoded, and fill another template with them", () => {
    expect(templateParams("/orders/[id]", "/orders/a%20b")).toEqual({ id: "a%20b" });
    expect(templateParams("/docs/[...slug]", "/docs/a/b")).toEqual({ slug: "a/b" });
    expect(templateParams("/docs/[[...slug]]", "/docs")).toEqual({});
    expect(templateParams("/orders/[id]", "/cart")).toBeUndefined();
    expect(templateParams("/orders/[id]", "/orders/1/x")).toBeUndefined();

    expect(fillTemplate("/cart", {})).toBe("/cart");
    expect(fillTemplate("/", {})).toBe("/");
    expect(fillTemplate("/orders/[id]/receipt", { id: "a%20b" })).toBe("/orders/a%20b/receipt");
    expect(fillTemplate("/orders/[id]", {})).toBeUndefined();
    expect(fillTemplate("/docs/[[...slug]]", {})).toBe("/docs");
    expect(fillTemplate("/docs/[...slug]", { slug: "a/b" })).toBe("/docs/a/b");
  });
});
