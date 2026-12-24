"use client";

import { type PeriodPreset, PERIOD_PRESETS } from "@factory/core";
import { CalendarIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import type { PeriodChoice } from "../../list-query";

const SHORT: Record<PeriodPreset, string> = { "7d": "7d", "30d": "30d", "90d": "90d", month: "This month" };

/** The spend period as one segmented control: a link per preset, and Custom opening a popover with the two UTC days. Both write the same `period`, `from` and `to` query the page reads. */
export function PeriodControl({ path, choice, from, to }: { path: string; choice: PeriodChoice; from: string; to: string }) {
  return (
    <SegmentedControl size="sm" aria-label="Period" render={<nav />}>
      {(Object.keys(PERIOD_PRESETS) as PeriodPreset[]).map((preset) => (
        <SegmentedControlItem key={preset} aria-current={choice === preset ? "page" : undefined} title={PERIOD_PRESETS[preset].label} className="text-muted-foreground text-xs tabular-nums hover:text-foreground sm:text-xs" render={<Link href={`${path}?period=${preset}`} scroll={false} />}>
          {SHORT[preset]}
        </SegmentedControlItem>
      ))}
      <Popover>
        <PopoverTrigger aria-current={choice === "custom" ? "page" : undefined} className="text-muted-foreground text-xs hover:text-foreground sm:text-xs" render={<SegmentedControlItem />}>
          <CalendarIcon aria-hidden className="size-3.5 sm:size-3.5" />
          Custom
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-64">
          <form action={path} className="flex flex-col gap-3">
            <input type="hidden" name="period" value="custom" />
            <p className="text-muted-foreground text-xs">Whole UTC days, both included.</p>
            <div className="grid grid-cols-2 gap-2">
              <Field>
                <FieldLabel htmlFor="period-from" className="text-xs">
                  From
                </FieldLabel>
                <Input id="period-from" name="from" type="date" required defaultValue={from} className="text-xs sm:text-xs" />
              </Field>
              <Field>
                <FieldLabel htmlFor="period-to" className="text-xs">
                  To
                </FieldLabel>
                <Input id="period-to" name="to" type="date" required defaultValue={to} className="text-xs sm:text-xs" />
              </Field>
            </div>
            <Button type="submit" size="sm">
              Apply
            </Button>
          </form>
        </PopoverPopup>
      </Popover>
    </SegmentedControl>
  );
}
