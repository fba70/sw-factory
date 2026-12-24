"use client";

import { createContext, useContext } from "react";
import type { FeedStatus } from "../../live/use-event-source";

const FeedReach = createContext<FeedStatus>("live");

export const FeedReachProvider = FeedReach.Provider;

/** Why a job's submit buttons wait: the feed lost the factory, so a submit would only fail. Null while it is reachable. */
export function useUnreachable(): string | null {
  const status = useContext(FeedReach);
  if (status === "reconnecting") return "Reconnecting to the factory. Try again in a moment.";
  if (status === "signed_out") return "You were signed out. Sign in again to act on this job.";
  return null;
}
