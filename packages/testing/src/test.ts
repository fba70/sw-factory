import { expect as jestExpect } from "expect";
import * as runner from "node:test";
import { format, inspect } from "node:util";

/** The least a body gets, whatever limit it asks for: a limit only catches a hang, and on Neon every statement is a network round trip. */
const LEAST_TIMEOUT_MS = 120_000;

type Body = () => unknown;
type Options = number | { timeout?: number };
type Hook = (body: Body, options?: Options) => void;
type Row = readonly unknown[];
type Titled<A extends unknown[]> = (title: string, body: (...args: A) => unknown, options?: Options) => void;

const timeoutOf = (options?: Options) => ({ timeout: Math.max(LEAST_TIMEOUT_MS, (typeof options === "number" ? options : options?.timeout) ?? 0) });
/** The runner passes its context to a body, which a body written with optional parameters would read as an argument. */
const bare = (body: Body) => async () => void (await body());

const hook =
  (register: typeof runner.before): Hook =>
  (body, options) =>
    register(bare(body), timeoutOf(options));

export const beforeAll = hook(runner.before);
export const afterAll = hook(runner.after);
export const beforeEach = hook(runner.beforeEach);
export const afterEach = hook(runner.afterEach);

function titleOf(title: string, args: Row, index: number): string {
  let used = 0;
  return title.replace(/%([#%psdifjo])/g, (whole, kind: string) => {
    if (kind === "%") return "%";
    if (kind === "#") return String(index);
    if (used >= args.length) return whole;
    const value = args[used++];
    return kind === "p" || kind === "o" ? inspect(value, { breakLength: Infinity }) : format(`%${kind}`, value);
  });
}

interface Declare {
  (title: string, body: Body, options?: Options): void;
  skip(title: string, body?: Body, options?: Options): void;
  skipIf(condition: boolean): (title: string, body: Body, options?: Options) => void;
  each<T extends unknown[] | [unknown]>(rows: readonly T[]): Titled<T>;
  each<T extends Row>(rows: readonly T[]): Titled<[...T]>;
  each<T>(rows: readonly T[]): Titled<[T]>;
}

function declare(register: (title: string, body: Body, options?: Options) => void, skip: (title: string) => void): Declare {
  return Object.assign((title: string, body: Body, options?: Options) => register(title, body, options), {
    skip: (title: string) => skip(title),
    skipIf: (condition: boolean) => (title: string, body: Body, options?: Options) => (condition ? skip(title) : register(title, body, options)),
    each: ((rows: Row) => (title: string, body: (...args: unknown[]) => unknown, options?: Options) =>
      rows.forEach((row, index) => {
        const args: Row = Array.isArray(row) ? row : [row];
        register(titleOf(title, args, index), () => body(...args), options);
      })) as Declare["each"],
  });
}

export const test = declare(
  (title, body, options) => void runner.test(title, timeoutOf(options), bare(body)),
  (title) => void runner.test(title, { skip: true }),
);
export const describe = declare(
  (title, body) => void runner.describe(title, () => void body()),
  (title) => void runner.describe(title, { skip: true }),
);

declare module "expect" {
  interface Matchers<R extends void | Promise<void>> {
    toStartWith(prefix: string): R;
    toEndWith(suffix: string): R;
    toBeString(): R;
  }
}

const verdict = (pass: boolean, received: unknown, claim: string) => ({ pass, message: () => `expected ${inspect(received)} ${pass ? "not " : ""}${claim}` });

jestExpect.extend({
  toStartWith: (received: unknown, prefix: string) => verdict(typeof received === "string" && received.startsWith(prefix), received, `to start with ${inspect(prefix)}`),
  toEndWith: (received: unknown, suffix: string) => verdict(typeof received === "string" && received.endsWith(suffix), received, `to end with ${inspect(suffix)}`),
  toBeString: (received: unknown) => verdict(typeof received === "string", received, "to be a string"),
});

type Expectation = ReturnType<typeof jestExpect>;

/** Puts the caller's note in front of a failed matcher's message. */
function noted<T extends object>(target: T, note: string): T {
  const explain = (error: unknown) => {
    if (error instanceof Error) error.message = `${note}\n${error.message}`;
    return error;
  };
  return new Proxy(target, {
    get(from, name) {
      const value: unknown = Reflect.get(from, name);
      if (typeof value === "object" && value !== null) return noted(value, note);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        try {
          const result: unknown = value.apply(from, args);
          return result instanceof Promise ? result.catch((error: unknown) => Promise.reject(explain(error))) : result;
        } catch (error) {
          throw explain(error);
        }
      };
    },
  });
}

/** Stands in for a value of any type, so an expected object can hold one where its type wants a string or a number. */
type Matcher<A extends unknown[]> = (...args: A) => never;

export const expect = Object.assign(<T = unknown>(actual: T, note?: string): Expectation => (note === undefined ? jestExpect(actual) : noted(jestExpect(actual), note)), {
  any: jestExpect.any as Matcher<[type: unknown]>,
  anything: jestExpect.anything as Matcher<[]>,
  arrayContaining: jestExpect.arrayContaining as Matcher<[items: Row]>,
  objectContaining: jestExpect.objectContaining as Matcher<[fields: object]>,
  stringContaining: jestExpect.stringContaining as Matcher<[part: string]>,
  stringMatching: jestExpect.stringMatching as Matcher<[pattern: string | RegExp]>,
  not: jestExpect.not as unknown as Record<"arrayContaining" | "objectContaining" | "stringContaining" | "stringMatching", Matcher<[value: unknown]>>,
});

/** A recording function: `mock.calls` holds the arguments of every call. */
export function fn<A extends unknown[] = unknown[], R = unknown>(implementation?: (...args: A) => R) {
  const calls: A[] = [];
  const results: { type: "return" | "throw"; value: unknown }[] = [];
  return Object.assign(
    (...args: A): R => {
      calls.push(args);
      try {
        const value = implementation?.(...args) as R;
        results.push({ type: "return", value });
        return value;
      } catch (error) {
        results.push({ type: "throw", value: error });
        throw error;
      }
    },
    // The matchers accept only a function that carries these two.
    { mock: { calls, results }, _isMockFunction: true, getMockName: () => "fn" },
  );
}

/**
 * Replaces a module for everything imported after this call. Pass `import.meta.resolve("./module")`, so the path is read
 * from the calling file, and import the module under test with `await import()` afterwards.
 */
export function mockModule(url: string, exports: Record<string, unknown>): void {
  // A CommonJS module spread by a caller carries its whole self under these names, which cannot be defined twice.
  const { default: _default, "module.exports": _module, ...named } = exports;
  runner.mock.module(url, { exports: named } as Parameters<typeof runner.mock.module>[1]);
}

/** Replaces a method until `mockRestore()`. */
export function replaceMethod<T extends object, K extends keyof T>(target: T, name: K, implementation: T[K]): { mockRestore(): void } {
  const original = target[name];
  target[name] = implementation;
  return { mockRestore: () => void (target[name] = original) };
}

/** Sets the clock that `Date` reads and leaves timers real. Call it without a date to go back to the real clock. */
export function setSystemTime(now?: Date): void {
  runner.mock.timers.reset();
  if (now) runner.mock.timers.enable({ apis: ["Date"], now });
}

export const fakeTimers = {
  use: () => runner.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() }),
  advance: (ms: number) => runner.mock.timers.tick(ms),
  restore: () => runner.mock.timers.reset(),
};
