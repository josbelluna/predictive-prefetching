# predictive-prefetching

Code for the ECE 910 M.Eng. capstone report *Comparing Prefetching Strategies for Web Applications: Framework, Browser, and Learned Prediction* (University of Alberta, Fall 2026).

The project compares seven ways of choosing which pages a website prefetches, on the same real visits:

| Arm | Strategy |
| --- | --- |
| `off` | No prefetching (the baseline) |
| `stock` | Next.js default: prefetch links as they appear on screen and on hover |
| `speculation` | Chrome Speculation Rules, `moderate` eagerness (prefetch after the pointer rests on a link) |
| `guessjs` | The Guess.js library, trained on the same visits |
| `counter` | Learned: how often each page follows each page, per condition (landing, scroll, dwell, area, hover, form) |
| `graph` | Learned: the counter with up to two previous pages of history, backed off to shorter histories |
| `ml` | Learned: a LightGBM model compiled into the same table format as the graph |

The three learned strategies write the same rule file (the *mapper*), such as "on `/products/[id]`, after 50% scroll, prefetch `/cart`". A small client executor applies it, and because rules name pages rather than links, it can also prefetch pages reached through buttons and forms.

The data is the public GA4 sample of the Google Merchandise Store (BigQuery `bigquery-public-data.ga4_obfuscated_sample_ecommerce`), converted into sessions and replayed both offline and in a real browser against a demo store that rebuilds the site's pages.

## Layout

| Path | Contents |
| --- | --- |
| [`packages/pp-sdk`](packages/pp-sdk) | Browser telemetry and the prefetch executor that applies a mapper |
| [`packages/pp-core`](packages/pp-core) | Page views, conditions, the `Predictor` interface, the mapper compiler, GA4 conversion, and the offline evaluator |
| [`packages/pp-predictors`](packages/pp-predictors) | The counter and graph predictors |
| [`ml`](ml) | The ML predictor (Python): trains LightGBM or logistic regression and writes a prediction table |
| [`packages/pp-guessjs`](packages/pp-guessjs) | Runs the Guess.js library on the same training data |
| [`packages/pp-next`](packages/pp-next) | Next.js App Router adapter: provider, managed `Link`, Speculation Rules and Guess.js arms |
| [`packages/pp-server`](packages/pp-server) | Event ingest, mapper serving, and the `mapper` CLI (GA4 import, build, eval); [`sql/`](packages/pp-server/sql) has the BigQuery export |
| [`apps/demo`](apps/demo) | The demo store (Next.js) used by the browser replay, with a debug panel |
| [`packages/pp-bench`](packages/pp-bench) | The browser replay: Playwright, network throttling, and the summary statistics |
| [`results/bench`](results/bench) | Summaries of the browser replay runs reported in the report |

## Requirements

- Node.js 22.12 or later and pnpm 11
- Python 3.12 and [uv](https://docs.astral.sh/uv/) for the ML predictor
- The Google Cloud `bq` CLI, to export the GA4 sample

```sh
pnpm install
pnpm build
pnpm test
pnpm typecheck
(cd ml && uv sync --extra lightgbm && uv run pytest)
pnpm --filter pp-bench exec playwright install chromium
```

## Reproducing the results

All generated files go under `data/` and `maps/`, which are not committed.

**1. Export and convert the GA4 sample.** The header of [`ga4-export.sql`](packages/pp-server/sql/ga4-export.sql) shows how to export the full three months to `data/ga4/`. Then convert the export into sessions and write the demo store's pages:

```sh
pnpm --filter pp-server mapper ga4 --in data/ga4
pnpm --filter pp-server mapper catalog --events data/events/ga4 --site ga4
```

**2. Train the ML predictor.** This exports the page views with their conditions and writes `data/ml/ga4.predictions.json`:

```sh
pnpm --filter pp-server mapper ml-export --events data/events/ga4 --site ga4
cd ml && uv run --extra lightgbm python -m pp_ml.train --site ga4 --model lightgbm && cd ..
```

**3. Offline evaluation.** Trains the counter and graph on the train split, and scores them, the ML table, and the popularity baseline on the test split:

```sh
pnpm --filter pp-server mapper eval --events data/events/ga4 --site ga4 --action-threshold 0.1
```

**4. Browser replay.** Each arm runs on its own over the same 300 test sessions, on Fast 4G and Slow 3G. The first run builds the demo; the others reuse the build. Each run takes from under an hour to a few hours.

```sh
B="pnpm bench -- --funnel-share 0.5 --concurrency 6 --networks 4g,slow-3g"
$B --arms off --out data/bench/off.json
$B --arms stock --skip-build --out data/bench/stock.json
$B --arms speculation --skip-build --out data/bench/speculation.json
$B --arms guessjs --skip-build --out data/bench/guessjs.json
$B --arms counter --skip-build --action-threshold 0.1 --out data/bench/counter.json
$B --arms graph --skip-build --action-threshold 0.1 --out data/bench/graph.json
$B --arms ml --skip-build --action-threshold 0.1 --out data/bench/ml.json
```

`--action-threshold 0.1` lowers the probability a target needs, from 0.2 to 0.1, when at least half of the known navigations to it start from a button or form. A run never overwrites an earlier one: when the output exists, it writes `<name>.v2.json`, and so on.

Then pair every arm with `off`, step by step, to get the latency saved:

```sh
cd packages/pp-bench
pnpm exec tsx scripts/combine.ts ../../data/bench/combined.json \
  ../../data/bench/{off,stock,speculation,guessjs,counter,graph,ml}.sessions.ndjson
```

[`results/bench`](results/bench) holds the summary of each run used in the report and `combined.json`. The per-session logs (about 1 MB per arm) are left out.

## Trying the demo

```sh
pnpm synth   # synthetic sessions for the demo's own routes
pnpm start   # production build of the demo on http://localhost:3000, with pp-server
```

A panel in the corner shows the rules for the current page, what each one prefetched, and how the last click went. `pnpm dev` runs everything in watch mode, but Next.js only prefetches in production builds.
