import { describe, expect, test } from "vitest";
import { cellsByRoute, compileMapper, EXIT, explainRoute, pageViewsFromRows, synthesize, type PredictionCell } from "pp-core";
import { CounterPredictor } from "../src/counter";
import { GraphPredictor, type GraphOptions } from "../src/graph";

interface Visit {
  route: string;
  history?: string[];
  next: string | null;
  scroll?: number;
}

const visit = (v: Visit) => ({
  route: v.route,
  history: v.history ?? [],
  next_route: v.next,
  scroll_pct: v.scroll ?? 0,
  dwell_ms: 0,
  hovers: [],
  areas: [],
  forms: [],
});

function graphOf(visits: [Visit, number][], options: GraphOptions = {}): GraphPredictor {
  const graph = new GraphPredictor(options);
  for (const [v, times] of visits) {
    for (let i = 0; i < times; i++) graph.add(visit(v));
  }
  return graph;
}

const cellOf = (cells: PredictionCell[], route: string, after: string[]) =>
  cells.find((c) => c.route === route && c.when === "land" && JSON.stringify(c.after) === JSON.stringify(after));

describe("GraphPredictor", () => {
  test("counts each page view under every history suffix up to k", () => {
    const graph = graphOf([[{ route: "/c", history: ["/a", "/b"], next: "/d" }, 1]], { k: 2 });
    const byAfter = graph.cells.get("/c")!.get("land")!;
    expect([...byAfter.values()].map((c) => [c.after, c.n])).toEqual([
      [[], 1],
      [["/b"], 1],
      [["/a", "/b"], 1],
    ]);
  });

  test("a history shorter than k gives only the suffixes it has, and k caps longer ones", () => {
    const short = graphOf([[{ route: "/b", history: ["/a"], next: null }, 1]], { k: 2 });
    expect([...short.cells.get("/b")!.get("land")!.values()].map((c) => c.after)).toEqual([[], ["/a"]]);
    const capped = graphOf([[{ route: "/d", history: ["/a", "/b", "/c"], next: null }, 1]], { k: 1 });
    expect([...capped.cells.get("/d")!.get("land")!.values()].map((c) => c.after)).toEqual([[], ["/c"]]);
  });

  test("a cell with history is smoothed toward the cell it backs off to, exits included", () => {
    const graph = graphOf(
      [
        [{ route: "/b", history: ["/a"], next: "/c" }, 8],
        [{ route: "/b", history: ["/a"], next: null }, 2],
        [{ route: "/b", history: ["/z"], next: "/d" }, 10],
      ],
      { k: 1, alpha: 2, minSupport: 5 },
    );
    const { cells } = graph.table();
    // Backoff q: /c 8/20, /d 10/20, exit 2/20.
    expect(cellOf(cells, "/b", [])!.next).toEqual({ "/c": 0.4, "/d": 0.5, [EXIT]: 0.1 });
    const fromA = cellOf(cells, "/b", ["/a"])!;
    expect(fromA.n).toBe(10);
    expect(fromA.next["/c"]).toBeCloseTo((8 + 2 * 0.4) / 12);
    expect(fromA.next["/d"]).toBeCloseTo((0 + 2 * 0.5) / 12);
    expect(fromA.next[EXIT]).toBeCloseTo((2 + 2 * 0.1) / 12);
    expect(Object.values(fromA.next).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  test("smoothing chains: a length-2 cell backs off to the smoothed length-1 cell", () => {
    const graph = graphOf(
      [
        [{ route: "/c", history: ["/a", "/b"], next: "/x" }, 4],
        [{ route: "/c", history: ["/z", "/b"], next: "/y" }, 4],
        [{ route: "/c", history: [], next: "/y" }, 2],
      ],
      { k: 2, alpha: 1, minSupport: 1 },
    );
    const { cells } = graph.table();
    const q1 = cellOf(cells, "/c", ["/b"])!.next;
    // Root: /x 0.4, /y 0.6. ["/b"]: /x (4 + 0.4) / 9, /y (4 + 0.6) / 9.
    expect(q1["/x"]).toBeCloseTo(4.4 / 9);
    expect(cellOf(cells, "/c", ["/a", "/b"])!.next["/x"]).toBeCloseTo((4 + q1["/x"]!) / 5);
    expect(cellOf(cells, "/c", ["/a", "/b"])!.next["/y"]).toBeCloseTo(q1["/y"]! / 5);
  });

  test("cells with history under minSupport are left out of the table; history-free cells always stay", () => {
    const graph = graphOf(
      [
        [{ route: "/b", history: ["/a"], next: "/c" }, 19],
        [{ route: "/b", history: ["/z"], next: "/c" }, 20],
      ],
      { k: 1 },
    );
    const afters = graph.table().cells.map((c) => c.after);
    expect(afters).toEqual([[], ["/z"]]);
    expect(graph.table().trained_on).toEqual({ pageviews: 39, k: 1 });
  });

  test("with k = 0 its table is the counter's", () => {
    const pageviews = pageViewsFromRows(synthesize({ sessions: 300, now: new Date(Date.UTC(2026, 9, 1)) }));
    const counter = new CounterPredictor();
    const graph = new GraphPredictor({ k: 0 });
    for (const pv of pageviews) {
      counter.add(pv);
      graph.add(pv);
    }
    expect(graph.table().cells).toEqual(counter.table().cells);
  });

  test("on synthetic sessions, its mapper finds the history rule and the report's rules are the mapper's", () => {
    const graph = new GraphPredictor();
    for (const pv of pageViewsFromRows(synthesize({ sessions: 1_500, now: new Date(Date.UTC(2026, 9, 1)) }))) graph.add(pv);
    const mapper = compileMapper(graph.table(), { version: 1 });
    expect(mapper.method).toBe("graph");
    const fromProduct = mapper.routes["/shop/[category]"]!.find((r) => r.when === "land" && r.after?.at(-1) === "/products/[id]");
    expect(fromProduct?.prefetch.map((t) => t.route)).toContain("/cart");
    for (const [route, cells] of cellsByRoute(graph.table())) {
      const fromReport = explainRoute(cells)
        .filter((r) => r.rule)
        .map((r) => ({ when: r.when, after: r.after, prefetch: r.candidates.filter((c) => c.status === "rule").map((c) => c.route) }));
      const fromMapper = (mapper.routes[route] ?? []).map((r) => ({ when: r.when, after: r.after ?? [], prefetch: r.prefetch.map((t) => t.route) }));
      expect(fromReport).toEqual(fromMapper);
    }
  });

  test("rejects a k longer than the history page views keep", () => {
    expect(() => new GraphPredictor({ k: 4 })).toThrow();
  });
});
