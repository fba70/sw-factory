"use client";

import { createContext, type ReactNode, use } from "react";

const ComputeRate = createContext<number | null>(null);

export function ComputeRateProvider({ usdPerHour, children }: { usdPerHour: number; children: ReactNode }) {
  return <ComputeRate value={usdPerHour}>{children}</ComputeRate>;
}

export function useComputeRate(): number {
  const usdPerHour = use(ComputeRate);
  if (usdPerHour === null) throw new Error("useComputeRate needs the dashboard layout's ComputeRateProvider");
  return usdPerHour;
}
