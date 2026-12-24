"use client";

import { unstable_rethrow } from "next/navigation";
import { type FormEvent, startTransition, useActionState, useSyncExternalStore } from "react";

export const UNREACHABLE = "Could not reach the factory. Your input is kept, so try again.";
export const SERVER_FAILED = "The factory could not finish that. Your input is kept, so try again.";
/** The same failures for a form that takes nothing typed, such as a lone button. */
export const UNREACHABLE_BARE = "Could not reach the factory. Try again.";
export const SERVER_FAILED_BARE = "The factory could not finish that. Try again.";

/** `typed`: the form holds something the person typed, which a failure keeps, so the message says so. */
export interface FormOptions {
  typed?: boolean;
}

/** Builds a form's own error state, for a request that failed before the action could return one. */
export type Failure<S> = (message: string) => S;

/** For the states shaped `{ kind: "error"; message }`. */
export const kindError = <S extends { kind: string }>(message: string): S => ({ kind: "error", message }) as unknown as S;

/** For the states shaped `{ error: string | null }`. */
export const fieldError = <S extends { error: string | null }>(message: string) => ({ error: message }) as S;

/** fetch rejects with a TypeError when the request never reached the server. */
export const failureMessage = (error: unknown, { typed = true }: FormOptions = {}) =>
  error instanceof TypeError ? (typed ? UNREACHABLE : UNREACHABLE_BARE) : typed ? SERVER_FAILED : SERVER_FAILED_BARE;

const noSubscribe = () => () => {};

/** False in the server render and during hydration, true once React owns the page. */
export const useHydrated = () => useSyncExternalStore(noSubscribe, () => true, () => false);

/**
 * A thrown action (offline, a 500, a redeploy) becomes the form's own error state instead of reaching an error boundary.
 * Redirects and notFound still navigate. The wrapper is a client function, so a form that uses it directly must not
 * submit before hydration; prefer useFormAction, which enforces that.
 */
export function reachable<S, P>(action: (previous: S, payload: P) => Promise<S>, failure: Failure<NoInfer<S>>, options: FormOptions = {}): (previous: S, payload: P) => Promise<S> {
  return async (previous, payload) => {
    try {
      return await action(previous, payload);
    } catch (error) {
      unstable_rethrow(error);
      return failure(failureMessage(error, options));
    }
  };
}

/**
 * useActionState for a form whose typed input must survive a failure. React resets a form after its action runs,
 * whatever the action returned, so this submits through onSubmit, which skips that reset. A form that should empty on
 * success clears its own state, as a controlled field must anyway. Spread `form` onto the <form>.
 *
 * The action is a client function, which a native submit cannot post, so the form is inert until hydration: nothing in
 * it can be typed into or submitted, and nothing typed is lost when React takes over. A submit button outside the form
 * (`form="id"`) is not covered by inert, so it must also be disabled while `ready` is false.
 */
export function useFormAction<S>(action: (previous: S, form: FormData) => Promise<S>, initial: S, failure: Failure<NoInfer<S>>, options: FormOptions = {}) {
  // A state type parameter stays unresolved inside Awaited<S>; every form state here is a plain object, never a promise.
  const [state, dispatch, pending] = useActionState(reachable(action, failure, options) as (previous: Awaited<S>, form: FormData) => Promise<S>, initial as Awaited<S>);
  const ready = useHydrated();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => dispatch(data));
  };
  return { state: state as S, pending, ready, dispatch, form: { action: dispatch, onSubmit, inert: !ready } };
}
