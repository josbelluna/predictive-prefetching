import { StrictMode, useEffect } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const router = { prefetch: vi.fn() };
  return {
    pathname: "/first",
    router,
    telemetries: [] as Array<{
      config: Promise<unknown>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      notifyRouteChange: ReturnType<typeof vi.fn>;
      reportPrefetch: ReturnType<typeof vi.fn>;
    }>,
    executorConfigs: [] as Array<Promise<unknown> | undefined>,
    executorPrefetches: [] as Array<(href: string) => void>,
    executors: [] as Array<{
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      notifyRouteChange: ReturnType<typeof vi.fn>;
    }>,
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => mocks.router,
}));

vi.mock("pp-sdk", () => ({
  createTelemetry: vi.fn(() => {
    const telemetry = {
      config: Promise.resolve({
        arm: "counter",
        learning_enabled: true,
        mode: "mapper",
        telemetry_sample_rate: 1,
        mapper_url: "/mapper",
      }),
      start: vi.fn(),
      stop: vi.fn(),
      notifyRouteChange: vi.fn(),
      reportPrefetch: vi.fn(),
    };
    mocks.telemetries.push(telemetry);
    return telemetry;
  }),
  createExecutor: vi.fn((options: { config?: Promise<unknown>; prefetch: (href: string) => void }) => {
    mocks.executorConfigs.push(options.config);
    mocks.executorPrefetches.push(options.prefetch);
    const executor = { start: vi.fn(), stop: vi.fn(), notifyRouteChange: vi.fn() };
    mocks.executors.push(executor);
    return executor;
  }),
}));

import { PredictivePrefetchProvider, useExperimentArm, usePredictivePrefetchRuntime } from "../src";

const manifest = { routes: ["/first", "/second"] };

afterEach(() => {
  mocks.pathname = "/first";
  mocks.router.prefetch.mockReset();
  mocks.telemetries.length = 0;
  mocks.executors.length = 0;
  mocks.executorConfigs.length = 0;
  mocks.executorPrefetches.length = 0;
});

describe("PredictivePrefetchProvider", () => {
  it("starts and stops one live runtime safely under StrictMode", async () => {
    const view = render(
      <StrictMode>
        <PredictivePrefetchProvider site="test" manifest={manifest}>
          <Arm />
        </PredictivePrefetchProvider>
      </StrictMode>,
    );

    await waitFor(() => expect(mocks.telemetries).toHaveLength(1));
    expect(mocks.telemetries[0]?.start).toHaveBeenCalledOnce();
    expect(mocks.executors[0]?.start).toHaveBeenCalledOnce();
    expect(view.getByText("counter")).toBeTruthy();
    expect(mocks.telemetries[0]?.notifyRouteChange).not.toHaveBeenCalled();
    expect(mocks.executors[0]?.notifyRouteChange).not.toHaveBeenCalled();

    view.unmount();
    expect(mocks.executors[0]?.stop).toHaveBeenCalledOnce();
    expect(mocks.telemetries[0]?.stop).toHaveBeenCalledOnce();
  });

  it("reports rendered pathname changes to both SDK parts", async () => {
    const view = render(
      <PredictivePrefetchProvider site="test" manifest={manifest}>
        child
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(mocks.telemetries).toHaveLength(1));
    mocks.telemetries[0]?.notifyRouteChange.mockClear();
    mocks.executors[0]?.notifyRouteChange.mockClear();

    mocks.pathname = "/second";
    await act(() => view.rerender(
      <PredictivePrefetchProvider site="test" manifest={manifest}>
        child
      </PredictivePrefetchProvider>,
    ));

    expect(mocks.telemetries[0]?.notifyRouteChange).toHaveBeenCalledWith("/second", { navType: "push" });
    expect(mocks.executors[0]?.notifyRouteChange).toHaveBeenCalledWith("/second");
  });

  it("reports a back or forward navigation as pop", async () => {
    const view = render(
      <PredictivePrefetchProvider site="test" manifest={manifest}>
        child
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(mocks.telemetries).toHaveLength(1));

    window.dispatchEvent(new PopStateEvent("popstate"));
    mocks.pathname = "/second";
    await act(() => view.rerender(
      <PredictivePrefetchProvider site="test" manifest={manifest}>
        child
      </PredictivePrefetchProvider>,
    ));

    expect(mocks.telemetries[0]?.notifyRouteChange).toHaveBeenCalledWith("/second", { navType: "pop" });
  });

  it("reports a Navigation API traverse as pop even before popstate fires", async () => {
    const navigation = new EventTarget();
    Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
    try {
      const view = render(
        <PredictivePrefetchProvider site="test" manifest={manifest}>
          child
        </PredictivePrefetchProvider>,
      );
      await waitFor(() => expect(mocks.telemetries).toHaveLength(1));

      navigation.dispatchEvent(Object.assign(new Event("navigate"), { navigationType: "traverse" }));
      mocks.pathname = "/second";
      await act(() => view.rerender(
        <PredictivePrefetchProvider site="test" manifest={manifest}>
          child
        </PredictivePrefetchProvider>,
      ));

      expect(mocks.telemetries[0]?.notifyRouteChange).toHaveBeenCalledWith("/second", { navType: "pop" });
    } finally {
      Reflect.deleteProperty(window, "navigation");
    }
  });

  it("prefetches full pages when asked", async () => {
    render(
      <PredictivePrefetchProvider site="test" manifest={manifest} prefetchKind="full">
        child
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(mocks.executorPrefetches).toHaveLength(1));
    mocks.executorPrefetches[0]?.("/second");
    expect(mocks.router.prefetch).toHaveBeenCalledWith("/second", { kind: "full" });
  });

  it("exposes the live runtime and clears it when disabled", async () => {
    const view = render(
      <PredictivePrefetchProvider site="test" manifest={manifest}>
        <RuntimeState />
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(view.getByText("running")).toBeTruthy());

    view.rerender(
      <PredictivePrefetchProvider site="test" manifest={manifest} enabled={false}>
        <RuntimeState />
      </PredictivePrefetchProvider>,
    );
    expect(view.getByText("idle")).toBeTruthy();
  });

  it("gives the executor the transformed config and leaves it unset otherwise", async () => {
    const transformConfig = vi.fn((config) => config && { ...config, mapper_url: "/mapper?method=graph" });
    const view = render(
      <PredictivePrefetchProvider site="test" manifest={manifest} transformConfig={transformConfig}>
        child
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(mocks.executorConfigs).toHaveLength(1));
    await expect(mocks.executorConfigs[0]).resolves.toMatchObject({ mapper_url: "/mapper?method=graph" });
    expect(transformConfig).toHaveBeenCalledOnce();
    view.unmount();

    render(
      <PredictivePrefetchProvider site="test" manifest={manifest}>
        child
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(mocks.executorConfigs).toHaveLength(2));
    expect(mocks.executorConfigs[1]).toBeUndefined();
  });

  it("waits for consent and does not start when denied", async () => {
    let decide!: (allowed: boolean) => void;
    const consent = vi.fn(() => new Promise<boolean>((resolve) => {
      decide = resolve;
    }));
    render(
      <PredictivePrefetchProvider site="test" manifest={manifest} consent={consent}>
        child
      </PredictivePrefetchProvider>,
    );

    expect(mocks.telemetries).toHaveLength(0);
    await act(async () => decide(false));
    expect(mocks.telemetries).toHaveLength(0);
  });

  it("stays stock while disabled and starts and stops across enabled toggles without remounting children", async () => {
    const consent = vi.fn(() => true);
    const mounted = vi.fn();
    const unmounted = vi.fn();
    const view = render(
      <PredictivePrefetchProvider site="test" manifest={manifest} enabled={false} consent={consent}>
        <Arm />
        <Lifecycle mounted={mounted} unmounted={unmounted} />
      </PredictivePrefetchProvider>,
    );

    expect(view.getByText("stock")).toBeTruthy();
    expect(consent).not.toHaveBeenCalled();
    expect(mocks.telemetries).toHaveLength(0);
    expect(mounted).toHaveBeenCalledOnce();

    view.rerender(
      <PredictivePrefetchProvider site="test" manifest={manifest} enabled consent={consent}>
        <Arm />
        <Lifecycle mounted={mounted} unmounted={unmounted} />
      </PredictivePrefetchProvider>,
    );
    await waitFor(() => expect(view.getByText("counter")).toBeTruthy());
    expect(consent).toHaveBeenCalledOnce();
    expect(mocks.telemetries).toHaveLength(1);
    expect(mounted).toHaveBeenCalledOnce();

    view.rerender(
      <PredictivePrefetchProvider site="test" manifest={manifest} enabled={false} consent={consent}>
        <Arm />
        <Lifecycle mounted={mounted} unmounted={unmounted} />
      </PredictivePrefetchProvider>,
    );
    expect(view.getByText("stock")).toBeTruthy();
    expect(mocks.executors[0]?.stop).toHaveBeenCalledOnce();
    expect(mocks.telemetries[0]?.stop).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();

    view.unmount();
    expect(unmounted).toHaveBeenCalledOnce();
  });
});

function RuntimeState() {
  const runtime = usePredictivePrefetchRuntime();
  return <span>{runtime ? "running" : "idle"}</span>;
}

function Arm() {
  return <span>{useExperimentArm() ?? "pending"}</span>;
}

function Lifecycle({ mounted, unmounted }: { mounted: () => void; unmounted: () => void }) {
  useEffect(() => {
    mounted();
    return unmounted;
  }, [mounted, unmounted]);
  return null;
}
