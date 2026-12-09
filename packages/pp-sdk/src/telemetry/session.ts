import type { Route } from "./schema";

/**
 * Anonymous per-tab session.
 *
 * State lives in `sessionStorage`, so `sid`, `seq` and the session clock
 * survive reloads in the same tab and disappear with it. There are no cookies
 * and nothing links one tab session to another.
 */

const STORAGE_KEY = "pp:session";
const U32_MAX = 0xffffffff;

export interface SessionClock {
  readonly timeOrigin: number;
  now(): number;
}

interface StoredSession {
  sid: string;
  /** Epoch milliseconds of session start. */
  start: number;
  /** Last `seq` handed out. */
  seq: number;
  /** Route of the last page view, so a full reload or MPA page knows its `prev_route`. */
  lastRoute?: Route;
  /** Per-session telemetry sampling decision. */
  sampled?: boolean;
}

export class Session {
  private constructor(
    private readonly state: StoredSession,
    private readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined,
    private readonly clock: SessionClock,
  ) {}

  static open(
    storage: Pick<Storage, "getItem" | "setItem"> | undefined,
    clock: SessionClock,
    random: () => number = Math.random,
  ): Session {
    const restored = storage ? readStored(storage) : undefined;
    const state: StoredSession = restored ?? {
      sid: randomUUID(random),
      start: Math.floor(clock.timeOrigin + clock.now()),
      seq: -1,
    };
    const session = new Session(state, storage, clock);
    if (!restored) session.persist();
    return session;
  }

  get sid(): string {
    return this.state.sid;
  }

  get lastRoute(): Route | undefined {
    return this.state.lastRoute;
  }

  set lastRoute(route: Route | undefined) {
    this.state.lastRoute = route;
    this.persist();
  }

  get sampled(): boolean | undefined {
    return this.state.sampled;
  }

  set sampled(value: boolean | undefined) {
    this.state.sampled = value;
    this.persist();
  }

  nextSeq(): number {
    this.state.seq = this.state.seq >= U32_MAX ? 0 : this.state.seq + 1;
    this.persist();
    return this.state.seq;
  }

  /** Session time in ms for a `performance.now()` timestamp (defaults to now). */
  t(perfNow: number = this.clock.now()): number {
    const t = Math.round(this.clock.timeOrigin + perfNow - this.state.start);
    return Math.min(Math.max(t, 0), U32_MAX);
  }

  persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Storage can be full or blocked (private mode, sandboxed iframes); keep the in-memory state.
    }
  }
}

function readStored(storage: Pick<Storage, "getItem">): StoredSession | undefined {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (
      typeof parsed.sid === "string" &&
      typeof parsed.start === "number" &&
      typeof parsed.seq === "number"
    ) {
      return parsed as StoredSession;
    }
  } catch {
    // Unreadable state starts a fresh session.
  }
  return undefined;
}

function randomUUID(random: () => number): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = randomBytes(random, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function randomBytes(random: () => number, n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < n; i++) bytes[i] = Math.floor(random() * 256);
  }
  return bytes;
}
