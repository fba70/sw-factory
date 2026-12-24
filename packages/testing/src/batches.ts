/** Runs `make` for 0 up to `count`, at most `size` at a time, so a suite never waits longer for a pool slot than the pool allows. */
export async function inBatches<T>(count: number, size: number, make: (index: number) => Promise<T>): Promise<T[]> {
  const made: T[] = [];
  while (made.length < count) {
    const from = made.length;
    made.push(...(await Promise.all(Array.from({ length: Math.min(size, count - from) }, (_, i) => make(from + i)))));
  }
  return made;
}
