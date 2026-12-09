import { expect, test } from "vitest";
import { buildGuessRuntime, guessReport } from "../src/index";

test("counts transitions between pathnames and leaves exits out", () => {
  expect(
    guessReport([
      { path: "/", next_path: "/shop/a" },
      { path: "/", next_path: "/shop/a" },
      { path: "/", next_path: "/cart" },
      { path: "/cart" },
    ]),
  ).toEqual({ "/": { "/shop/a": 2, "/cart": 1 } });
});

test("the generated runtime predicts like Guess.js: share of outgoing transitions, over the connection's threshold", async () => {
  const js = await buildGuessRuntime({ "/": { "/shop/a": 8, "/cart": 2 }, "/shop/a": { "/products/x": 1, "/": 3 } });
  const scope: { __GUESS__?: { guess(params: object): Record<string, { probability: number }> } } = {};
  new Function("window", "global", js)(undefined, scope);
  const guess = scope.__GUESS__!.guess;
  expect(guess({ path: "/", connection: "4g" })).toEqual({ "/shop/a": { probability: 0.8 }, "/cart": { probability: 0.2 } });
  expect(guess({ path: "/shop/a", connection: "3g" })).toEqual({ "/": { probability: 0.75 } });
  expect(guess({ path: "/products/x", connection: "4g" })).toEqual({});
}, 60_000);
