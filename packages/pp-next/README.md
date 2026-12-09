# pp-next

Next.js App Router adapter for `pp-sdk`. [`apps/demo`](../../apps/demo) uses it end to end.

## Provider

Mount it once in the root layout. It starts the telemetry and the prefetch executor after hydration, tells both about every pathname change (back and forward as `pop`), and prefetches through `router.prefetch`.

```tsx
import { PredictivePrefetchProvider } from "pp-next";
import manifest from "./route-manifest.json";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <PredictivePrefetchProvider site="my-site" manifest={manifest} endpoint="/pp">
          {children}
        </PredictivePrefetchProvider>
      </body>
    </html>
  );
}
```

| Prop | Purpose |
| --- | --- |
| `site`, `manifest` | Site ID and route manifest, as in `createTelemetry` |
| `enabled` | `false` keeps the SDK stopped and links on stock Next.js prefetching (default `true`) |
| `endpoint`, `basePath`, `allowAutomation` | Passed to the telemetry; `basePath` also to the executor |
| `consent` | Return `true` (or a promise of it) to allow startup; `false`, a rejection, or an exception keeps the SDK stopped |
| `resolve` | The executor's `resolve` hook for templates it cannot fill on its own |
| `transformConfig` | Adjust the config the executor uses, for example to pick a mapper; telemetry keeps the original |
| `prefetchKind` | `full` prefetches whole pages, including dynamic data; `auto` (default) is plain `router.prefetch` |
| `telemetryOptions`, `executorOptions` | Any other SDK options, such as `onEvent`, `onBatch`, or `onPrefetch` |

Pages mark their main content with `data-pp-ready` once it renders, so navigation timing ends at the right moment.

## Hooks

- `useExperimentArm()` returns the session's arm (`off`, `stock`, `counter`, `graph`, or `ml`) once the config arrives. A disabled provider reports `stock`.
- `usePredictivePrefetchRuntime()` returns `{ telemetry, executor }` while the SDK runs, for debugging panels.

## Link

`pp-next/link` is a drop-in `next/link`. It keeps Next.js prefetching only in the `stock` arm; otherwise the executor owns the prefetch budget. An explicit `prefetch` prop always wins.

```tsx
import Link from "pp-next/link";
```

## Route manifest

`pp-next-manifest` derives route templates from the App Router directory, skipping route groups, parallel-route slots, and `_private` folders:

```bash
pp-next-manifest --app-dir app --output route-manifest.json
```

Run it before `next dev` and `next build`, and give the same file to `pp-server` through `PP_MANIFEST`.

## Endpoint

Rewrite `/pp/*` to `pp-server` so requests stay same-origin:

```ts
// next.config.ts
export default {
  async rewrites() {
    return [{ source: "/pp/:path*", destination: `${process.env.PP_SERVER_URL ?? "http://localhost:4321"}/pp/:path*` }];
  },
};
```
