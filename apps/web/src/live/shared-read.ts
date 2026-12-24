/** A value every open stream of one process reads together: one read per change, however many tabs follow it. */
export interface SharedRead<T> {
  /** The value as of the latest change. Callers that ask while a read for that change runs share it. */
  read(): Promise<T>;
  /** Wakes on every change upstream. The first subscriber starts listening upstream, and the last one stops it. */
  subscribe(wake: () => void): () => void;
}

export interface SharedReadTiming {
  /** At most one read starts per this many ms, however many changes and callers arrive. */
  coalesceMs: number;
  /** A value older than this is read again even with no change, so a lost notification heals. */
  maxAgeMs: number;
}

interface Pending<T> {
  promise: Promise<T>;
  /** The change count the read saw when it started, or null while it waits out the coalesce window. */
  version: number | null;
}

export function sharedRead<T>(load: () => Promise<T>, listen: (wake: () => void) => () => void, timing: SharedReadTiming, clock: () => number = Date.now): SharedRead<T> {
  const wakes = new Set<() => void>();
  let stopListening: (() => void) | null = null;
  let version = 0;
  let lastStart = Number.NEGATIVE_INFINITY;
  let fresh: { version: number; at: number; value: T } | null = null;
  let pending: Pending<T> | null = null;
  /** Bumped when the last subscriber leaves: a read that started before then may have missed changes, so it never becomes `fresh`. */
  let epoch = 0;

  const changed = () => {
    version++;
    for (const wake of wakes) wake();
  };

  const start = (): Pending<T> => {
    const after = pending?.promise.catch(() => {});
    const startedIn = epoch;
    const next: Pending<T> = { version: null, promise: Promise.resolve(undefined as T) };
    next.promise = (async () => {
      await after;
      const wait = lastStart + timing.coalesceMs - clock();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      const seen = version;
      next.version = seen;
      lastStart = clock();
      const value = await load();
      if (startedIn === epoch && (fresh === null || seen >= fresh.version)) fresh = { version: seen, at: clock(), value };
      return value;
    })().finally(() => {
      if (pending === next) pending = null;
    });
    pending = next;
    return next;
  };

  return {
    read() {
      if (fresh && fresh.version === version && clock() - fresh.at < timing.maxAgeMs) return Promise.resolve(fresh.value);
      if (pending && (pending.version === null || pending.version === version)) return pending.promise;
      return start().promise;
    },
    subscribe(wake) {
      wakes.add(wake);
      stopListening ??= listen(changed);
      return () => {
        wakes.delete(wake);
        if (wakes.size === 0 && stopListening) {
          stopListening();
          stopListening = null;
          fresh = null;
          pending = null;
          epoch++;
        }
      };
    },
  };
}
