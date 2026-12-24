"use client";

import type { Role } from "@factory/core";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { NAV_MARK, navItemTone } from "@/components/shell/nav-item";
import { settingsSectionsFor } from "./sections";

/** The settings frame: a grouped section rail beside the content from lg up, a row of pills above it below that, where the app sidebar and a rail would leave the form too narrow. Hidden when a person has one section. */
export function SettingsShell({ role, children }: { role: Role; children: ReactNode }) {
  const pathname = usePathname();
  const sections = settingsSectionsFor(role);
  const groups = [...new Set(sections.map((section) => section.group))].map((label) => ({ label, items: sections.filter((section) => section.group === label) }));
  const pillsRef = useRef<HTMLElement>(null);
  const showNav = sections.length > 1;

  useEffect(() => {
    const scroller = pillsRef.current;
    const el = scroller?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!scroller || !el || scroller.scrollWidth <= scroller.clientWidth) return;
    const pill = el.getBoundingClientRect();
    const frame = scroller.getBoundingClientRect();
    scroller.scrollLeft += pill.left - frame.left - (frame.width - pill.width) / 2;
  }, [pathname]);

  return (
    <div className="flex min-h-[calc(100svh-5.25rem)] w-full text-foreground">
      {showNav ? (
        <aside className="sticky top-0 hidden h-svh [@media(min-height:32rem)]:top-11 [@media(min-height:32rem)]:h-[calc(100svh-5.25rem)] w-60 shrink-0 flex-col border-r bg-muted/30 px-3 py-4 lg:flex">
          <nav aria-label="Settings sections" className="flex flex-col">
            {groups.map((group) => (
              <div className="flex flex-col pt-5 first:pt-1" key={group.label}>
                <span className="px-2 pb-1.5 font-medium text-muted-foreground text-xs">{group.label}</span>
                <div className="flex flex-col gap-0.5">
                  {group.items.map(({ href, label, icon: Icon }) => {
                    const current = pathname === href;
                    return (
                      <Link
                        aria-current={current ? "page" : undefined}
                        className={cn(
                          "relative flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
                          navItemTone(current),
                        )}
                        href={href}
                        key={href}
                      >
                        {current ? <span aria-hidden className={NAV_MARK} /> : null}
                        <Icon aria-hidden />
                        <span className="truncate">{label}</span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </aside>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        {showNav ? (
          <nav
            aria-label="Settings sections"
            className="overflow-x-auto border-b px-4 py-2.5 [mask-image:linear-gradient(to_right,transparent,black_1rem,black_calc(100%-1rem),transparent)] [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden"
            ref={pillsRef}
          >
            <div className="flex w-max gap-1.5">
              {sections.map(({ href, label }) => {
                const current = pathname === href;
                return (
                  <Link
                    aria-current={current ? "page" : undefined}
                    className={cn(
                      "flex h-7 items-center rounded-full px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      navItemTone(current),
                    )}
                    href={href}
                    key={href}
                  >
                    {label}
                  </Link>
                );
              })}
            </div>
          </nav>
        ) : null}
        <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-10 px-4 pt-8 pb-24 lg:px-10 lg:pt-10">{children}</div>
      </div>
    </div>
  );
}
