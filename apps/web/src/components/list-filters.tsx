import { PERIOD_PRESETS } from "@factory/core";
import type { ReactNode } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import type { PeriodChoice } from "../list-query";

/** An `inline` field puts its label beside the control, as in the jobs filter menu. */
const INLINE_FIELD = "grid w-full grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-3";
const INLINE_LABEL = "text-muted-foreground text-xs font-normal";

/** Keyed by `value`, so a soft navigation to new filters resets the select instead of keeping the old pick. */
export function FilterSelect({ name, label, value, inline = false, children }: { name: string; label: string; value: string; inline?: boolean; children: ReactNode }) {
  return (
    <Field className={cn("w-auto", inline && INLINE_FIELD)}>
      <FieldLabel htmlFor={`filter-${name}`} className={cn(inline && INLINE_LABEL)}>
        {label}
      </FieldLabel>
      <NativeSelect key={value} id={`filter-${name}`} name={name} defaultValue={value} size="sm" className={cn(inline && "w-full [&>select]:text-[13px]")}>
        {children}
      </NativeSelect>
    </Field>
  );
}

function DateField({ name, label, value, inline }: { name: string; label: string; value: string | undefined; inline: boolean }) {
  return (
    <Field className={cn("w-auto", inline && cn(INLINE_FIELD, "hidden group-has-[option[value=custom]:checked]/period:grid"))}>
      <FieldLabel htmlFor={`filter-${name}`} className={cn(inline && INLINE_LABEL)}>
        {label}
      </FieldLabel>
      <Input key={value} id={`filter-${name}`} name={name} type="date" defaultValue={value} className={cn("h-7", inline && "w-full [&_input]:text-[13px]")} />
    </Field>
  );
}

/** Inline, the From and To fields show only while Custom range is picked. */
export function PeriodFields({ choice, from, to, all, inline = false }: { choice: PeriodChoice; from: string | undefined; to: string | undefined; all: string | null; inline?: boolean }) {
  const fields = (
    <>
      <FilterSelect name="period" label="Period" value={choice === "all" ? "" : choice} inline={inline}>
        {all === null ? null : <NativeSelectOption value="">{all}</NativeSelectOption>}
        {Object.entries(PERIOD_PRESETS).map(([id, { label }]) => (
          <NativeSelectOption key={id} value={id}>
            {label}
          </NativeSelectOption>
        ))}
        <NativeSelectOption value="custom">Custom range</NativeSelectOption>
      </FilterSelect>
      <DateField name="from" label="From" value={from} inline={inline} />
      <DateField name="to" label="To" value={to} inline={inline} />
    </>
  );
  return inline ? <div className="group/period flex flex-col gap-2">{fields}</div> : fields;
}
