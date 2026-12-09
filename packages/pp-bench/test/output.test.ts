import { describe, expect, test } from "vitest";
import { versionedPath } from "../src/output";

const existing = (...paths: string[]) => (p: string) => paths.includes(p);

describe("versionedPath", () => {
  test("keeps a free path", () => {
    expect(versionedPath("/b/graph.json", existing())).toBe("/b/graph.json");
  });

  test("moves to the first free version", () => {
    expect(versionedPath("/b/graph.json", existing("/b/graph.json", "/b/graph.v2.json"))).toBe("/b/graph.v3.json");
  });

  test("a leftover sessions file also takes the name", () => {
    expect(versionedPath("/b/graph.json", existing("/b/graph.sessions.ndjson"))).toBe("/b/graph.v2.json");
  });

  test("versions from the base name when --out already names a version", () => {
    expect(versionedPath("/b/graph.v2.json", existing("/b/graph.json", "/b/graph.v2.json"))).toBe("/b/graph.v3.json");
  });
});
