export type Cancel = () => void;

interface IdleWindow {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
}

/** Run `cb` when the main thread is idle, or after `timeout` ms at the latest. */
export function onIdle(win: IdleWindow, cb: () => void, timeout = 1000): Cancel {
  if (typeof win.requestIdleCallback === "function") {
    const handle = win.requestIdleCallback(cb, { timeout });
    return () => win.cancelIdleCallback?.(handle);
  }
  const handle = setTimeout(cb, 1);
  return () => clearTimeout(handle);
}

/** Run `cb` after `n` animation frames (a proxy for "layout has settled"). */
export function afterFrames(win: IdleWindow, n: number, cb: () => void): Cancel {
  let cancelled = false;
  let cancelCurrent: Cancel = () => {};
  const step = (remaining: number) => {
    if (cancelled) return;
    if (remaining <= 0) {
      cb();
      return;
    }
    if (typeof win.requestAnimationFrame === "function") {
      const handle = win.requestAnimationFrame(() => step(remaining - 1));
      cancelCurrent = () => win.cancelAnimationFrame?.(handle);
    } else {
      const handle = setTimeout(() => step(remaining - 1), 16);
      cancelCurrent = () => clearTimeout(handle);
    }
  };
  step(n);
  return () => {
    cancelled = true;
    cancelCurrent();
  };
}

/** Leading-and-trailing throttle: at most one call per `intervalMs`. */
export function throttle(fn: () => void, intervalMs: number, now: () => number): { call: () => void; cancel: Cancel } {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    timer = undefined;
    last = now();
    fn();
  };
  return {
    call() {
      if (timer !== undefined) return;
      const wait = last + intervalMs - now();
      if (wait <= 0) run();
      else timer = setTimeout(run, wait);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
