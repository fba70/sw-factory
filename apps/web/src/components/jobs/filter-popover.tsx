"use client";

import { FilterIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, type FormEvent, type ReactNode, use, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";

const Close = createContext<() => void>(() => {});

/** devl's header funnel. A dot marks it while a filter applies to the layout on screen. */
export function FilterPopover({ active, children }: { active: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button aria-label={active > 0 ? `Filter, ${active} active` : "Filter"} size="icon-sm" variant="ghost" className="relative data-popup-open:bg-accent" />}>
        <FilterIcon />
        {active > 0 ? <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-primary ring-2 ring-background" /> : null}
      </PopoverTrigger>
      {/* A link inside, such as Clear, navigates on the client and should close the popover like Apply does. */}
      <PopoverPopup align="end" aria-label="Filters" className="w-80" onClick={(event) => (event.target as Element).closest("a") && setOpen(false)}>
        <Close value={() => setOpen(false)}>{children}</Close>
      </PopoverPopup>
    </Popover>
  );
}

/** The query a filter form asks for: blank fields left out, and the custom days only with a custom period. */
export function filterQuery(form: FormData): URLSearchParams {
  const custom = form.get("period") === "custom";
  const params = new URLSearchParams();
  for (const [key, value] of form) {
    if (typeof value !== "string" || value === "") continue;
    if ((key === "from" || key === "to") && !custom) continue;
    params.set(key, value);
  }
  return params;
}

/** A GET form that navigates on the client to a clean URL and closes the popover. */
export function FilterForm({ action, children }: { action: string; children: ReactNode }) {
  const router = useRouter();
  const close = use(Close);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = filterQuery(new FormData(event.currentTarget)).toString();
    close();
    router.push(query ? `${action}?${query}` : action);
  };
  return (
    <form action={action} aria-label="Filters" className="flex flex-col gap-2" onSubmit={submit}>
      {children}
    </form>
  );
}
