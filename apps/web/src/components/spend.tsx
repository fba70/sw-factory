"use client";

import type { ModelSpend } from "@factory/core";
import { computeText, formatUsd, modelSpendText } from "../live/format";
import { useComputeRate } from "./compute-rate";

export function Spend({ model, computeSeconds, empty, suffix }: { model: ModelSpend; computeSeconds: number; empty?: string | undefined; suffix?: string | undefined }) {
  const usdPerHour = useComputeRate();
  const compute = computeSeconds > 0 ? computeText(computeSeconds, usdPerHour) : null;
  const spent = modelSpendText(model, compute ? formatUsd(0) : empty);
  return (
    <span className="tabular-nums">
      <span title={spent.title ?? undefined}>
        {spent.text}
        {suffix}
      </span>
      {compute ? <span title={compute.title ?? undefined}> · {compute.text}</span> : null}
    </span>
  );
}
