import { type BoardCard, JobId } from "@factory/core";
import { expect, test } from "@factory/testing/test";
import { BOARD_TIMING, type BoardFrame, streamBoard } from "./board-stream";
import { sharedRead } from "./shared-read";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function upstream() {
  const wakes = new Set<() => void>();
  return {
    listen: (wake: () => void) => {
      wakes.add(wake);
      return () => wakes.delete(wake);
    },
    listeners: () => wakes.size,
    notify: () => {
      for (const wake of wakes) wake();
    },
  };
}

test("callers asking at once share one read, and a later caller with no change gets the same value without a read", async () => {
  const hub = upstream();
  let reads = 0;
  const shared = sharedRead(async () => ++reads, hub.listen, { coalesceMs: 10, maxAgeMs: 60_000 });
  const off = shared.subscribe(() => {});
  expect(await Promise.all([shared.read(), shared.read(), shared.read()])).toEqual([1, 1, 1]);
  expect(await shared.read()).toBe(1);
  hub.notify();
  expect(await Promise.all([shared.read(), shared.read()]), "a change reads once more").toEqual([2, 2]);
  expect(reads).toBe(2);
  off();
});

test("a burst of changes starts at most one read per coalesce window", async () => {
  const hub = upstream();
  let reads = 0;
  const shared = sharedRead(async () => ++reads, hub.listen, { coalesceMs: 20, maxAgeMs: 60_000 });
  const off = shared.subscribe(() => {});
  await shared.read();
  const started = Date.now();
  for (let i = 0; i < 40; i++) {
    hub.notify();
    void shared.read();
    await settle(1);
  }
  expect(await shared.read(), "the last caller sees a read that started after the last change").toBe(reads);
  const windows = Math.ceil((Date.now() - started) / 20);
  expect(reads - 1, `40 changes over ${windows} windows`).toBeLessThanOrEqual(windows + 1);
  off();
});

test("a value past its age is read again with no change, and the last subscriber stops listening upstream", async () => {
  const hub = upstream();
  let now = 0;
  let reads = 0;
  const shared = sharedRead(async () => ++reads, hub.listen, { coalesceMs: 0, maxAgeMs: 1_000 }, () => now);
  const off = [shared.subscribe(() => {}), shared.subscribe(() => {})];
  expect(hub.listeners(), "one upstream listener for every subscriber").toBe(1);
  await shared.read();
  now = 999;
  expect(await shared.read()).toBe(1);
  now = 1_000;
  expect(await shared.read()).toBe(2);
  off.forEach((stop) => stop());
  expect(hub.listeners()).toBe(0);
});

test("a read still running when the last subscriber leaves is not cached, so the next tab reads the board again", async () => {
  const hub = upstream();
  let reads = 0;
  let release: (() => void) | null = null;
  const shared = sharedRead(
    async () => {
      const n = ++reads;
      if (n === 1) await new Promise<void>((resolve) => (release = resolve));
      return n;
    },
    hub.listen,
    { coalesceMs: 0, maxAgeMs: 60_000 },
  );
  const off = shared.subscribe(() => {});
  const first = shared.read();
  await settle(5);
  off();
  release!();
  expect(await first).toBe(1);
  const back = shared.subscribe(() => {});
  expect(await shared.read(), "the board changed while nobody listened, so the old read is not reused").toBe(2);
  back();
});

test("five open board tabs cost one board read per change, and each tab is still admitted on its own", async () => {
  const hub = upstream();
  let reads = 0;
  let stage: BoardCard["stage"] = "queued";
  const id = JobId.parse("dashboard:00000000-0000-4000-8000-000000000001");
  const board = sharedRead(
    async () => {
      reads++;
      return [{ id, stage } as BoardCard];
    },
    hub.listen,
    { coalesceMs: 20, maxAgeMs: 60_000 },
  );
  const timing = { ...BOARD_TIMING, coalesceMs: 20, pollMs: 60_000 };
  const aborts = Array.from({ length: 5 }, () => new AbortController());
  const admitted = [true, true, true, true, false];
  const received: BoardFrame[][] = [];
  const statuses: number[] = [];
  for (const [i, abort] of aborts.entries()) {
    const response = await streamBoard(new Request("http://factory.test/api/board/stream", { signal: abort.signal }), { isAdmitted: async () => admitted[i]!, board, timing });
    statuses.push(response.status);
    const frames: BoardFrame[] = [];
    received.push(frames);
    if (response.status !== 200) continue;
    void (async () => {
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      for (let buffer = ""; ; ) {
        const chunk = await reader.read().catch(() => ({ done: true, value: "" }));
        if (chunk.done) return;
        buffer += chunk.value;
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (raw.startsWith("data: ")) frames.push(JSON.parse(raw.slice(6)) as BoardFrame);
        }
      }
    })();
  }
  try {
    await settle(40);
    expect(statuses, "a connection whose principal is not admitted gets no stream").toEqual([200, 200, 200, 200, 401]);
    expect(reads, "four snapshots from one read").toBe(1);
    stage = "triage";
    hub.notify();
    await settle(80);
    expect(reads, "one change, one read for every tab").toBe(2);
    expect(received.slice(0, 4).map((frames) => frames.map((frame) => frame.type))).toEqual(Array.from({ length: 4 }, () => ["snapshot", "upsert"]));
  } finally {
    aborts.forEach((abort) => abort.abort());
  }
});
