"use client";

import { ArrowDownIcon, ArrowUpIcon, CornerDownLeftIcon } from "lucide-react";
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { STAGE_META } from "@/components/board/stage-meta";
import { insideLayer, isTyping } from "@/components/kit/use-list-keys";
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
} from "@/components/ui/command";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { type PaletteAction, type PaletteGroup, type PaletteItem, type PaletteSources, paletteGroups } from "./items";
import { type KeyToken, keyLabel, layerKeyOf, type Platform, platformOf, SHORTCUTS, spokenKeys } from "./shortcuts";

type Layer = "palette" | "shortcuts" | null;

const PaletteContext = createContext<{ openPalette: () => void; platform: Platform } | null>(null);

export function usePalette() {
  const palette = use(PaletteContext);
  if (!palette) throw new Error("usePalette needs the dashboard layout's palette");
  return palette;
}

function usePlatform(): Platform {
  const [platform, setPlatform] = useState<Platform>("mac");
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    setPlatform(platformOf(nav.userAgentData?.platform ?? nav.platform ?? ""));
  }, []);
  return platform;
}

export function Keys({ keys, platform, className }: { keys: readonly KeyToken[]; platform: Platform; className?: string }) {
  return (
    <KbdGroup aria-label={spokenKeys(keys, platform)} role="img" className={className}>
      {keys.map((key) => (
        <Kbd key={key} aria-hidden>
          {keyLabel(key, platform)}
        </Kbd>
      ))}
    </KbdGroup>
  );
}

function PaletteRow({ item }: { item: PaletteItem }) {
  switch (item.kind) {
    case "job":
      return (
        <>
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STAGE_META[item.stage].dot)} />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.jobKey}</span>
          <span className="hidden max-w-40 shrink-0 truncate font-mono text-xs text-faint-foreground sm:block">{item.repo}</span>
        </>
      );
    case "page":
      return (
        <>
          <item.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.parent ? <span className="shrink-0 text-xs text-muted-foreground">{item.parent}</span> : null}
        </>
      );
    case "action":
      return (
        <>
          <item.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </>
      );
  }
}

const optionName = (item: PaletteItem) => (item.kind === "job" ? `${item.label}, ${item.jobKey}, ${STAGE_META[item.stage].label}` : item.kind === "page" && item.parent ? `${item.parent}: ${item.label}` : item.label);

function CommandPalette({ open, onOpenChange, sources, onRun, opener }: { open: boolean; onOpenChange: (open: boolean) => void; sources: PaletteSources; onRun: (item: PaletteItem) => void; opener: () => HTMLElement | null }) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => paletteGroups(query, sources), [query, sources]);
  const restoreFocus = useRef(true);
  const run = (item: PaletteItem) => {
    restoreFocus.current = item.kind === "action" && item.action !== "new-job" && item.action !== "shortcuts";
    onOpenChange(false);
    onRun(item);
  };
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => {
        if (next) return;
        setQuery("");
        restoreFocus.current = true;
      }}
    >
      <CommandDialogPopup aria-label="Command palette" finalFocus={() => restoreFocus.current && (opener() ?? true)} className="motion-reduce:transition-none">
        <Command items={groups} filter={null} value={query} onValueChange={setQuery} itemToStringValue={(item) => (item as PaletteItem).label}>
          <CommandInput aria-label="Search pages, jobs and actions" placeholder="Search pages, jobs and actions" />
          <CommandPanel>
            <CommandEmpty>Nothing matches “{query.trim()}”.</CommandEmpty>
            <CommandList className="max-h-80">
              {(group: PaletteGroup) => (
                <CommandGroup key={group.label} items={group.items} className="not-first:mt-2">
                  <CommandGroupLabel>{group.label}</CommandGroupLabel>
                  <CommandCollection>
                    {(item: PaletteItem) => (
                      <CommandItem key={`${item.kind}:${item.id}`} value={item} aria-label={optionName(item)} onClick={() => run(item)} className="h-9 gap-2.5 text-[13px]">
                        <PaletteRow item={item} />
                      </CommandItem>
                    )}
                  </CommandCollection>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
          <CommandFooter className="px-4 py-2.5 pointer-coarse:hidden max-sm:hidden">
            <span className="flex items-center gap-3">
              <span className="flex items-center gap-1.5">
                <KbdGroup>
                  <Kbd>
                    <ArrowUpIcon />
                  </Kbd>
                  <Kbd>
                    <ArrowDownIcon />
                  </Kbd>
                </KbdGroup>
                Move
              </span>
              <span className="flex items-center gap-1.5">
                <Kbd>
                  <CornerDownLeftIcon />
                </Kbd>
                Open
              </span>
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>Esc</Kbd>
              Close
            </span>
          </CommandFooter>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}

function ShortcutSheet({ open, onOpenChange, platform, opener }: { open: boolean; onOpenChange: (open: boolean) => void; platform: Platform; opener: () => HTMLElement | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md motion-reduce:transition-none" bottomStickOnMobile={false} finalFocus={() => opener() ?? true}>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription className="sr-only">Every shortcut the dashboard handles.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4 pt-0">
          {SHORTCUTS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="pb-1 text-xs text-muted-foreground">{group.title}</h3>
              <ul className="divide-y">
                {group.shortcuts.map((shortcut) => (
                  <li key={shortcut.label} className="flex h-9 items-center justify-between gap-3 text-[13px]">
                    <span className="min-w-0 truncate">{shortcut.label}</span>
                    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <Keys keys={shortcut.keys} platform={platform} />
                      {shortcut.or ? (
                        <>
                          or
                          <Keys keys={shortcut.or} platform={platform} />
                        </>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export interface PaletteLayersProps {
  sources: PaletteSources;
  navigate: (href: string) => void;
  act: (action: Exclude<PaletteAction, "shortcuts">) => void;
  children: ReactNode;
}

/** The ⌘K palette and the `?` shortcut sheet. Keys pressed inside another dialog or menu belong to it. */
export function PaletteLayers({ sources, navigate, act, children }: PaletteLayersProps) {
  const [layer, setOpenLayer] = useState<Layer>(null);
  const platform = usePlatform();
  // Opened from a key or a state change, the layers have no trigger to return focus to, so they return it here.
  const opener = useRef<HTMLElement | null>(null);
  const shown = useRef<Layer>(null);
  const setLayer = useCallback((next: Layer | ((current: Layer) => Layer)) => {
    const value = typeof next === "function" ? next(shown.current) : next;
    if (shown.current === null && value !== null) opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    shown.current = value;
    setOpenLayer(value);
  }, []);
  // An opener inside a popup that has since closed, such as the mobile navigation's Search, would pull focus back into it.
  const openerOf = useCallback(() => (opener.current?.isConnected && !opener.current.closest("[data-closed]") ? opener.current : null), []);
  const platformRef = useRef(platform);
  useEffect(() => {
    platformRef.current = platform;
  }, [platform]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const key = layerKeyOf(event, isTyping(event.target), platformRef.current);
      if (key === null) return;
      const foreign = insideLayer(event.target);
      if (key === "palette") {
        event.preventDefault();
        setLayer((current) => (current === "palette" ? null : current === null && foreign ? null : "palette"));
        return;
      }
      if (foreign) return;
      event.preventDefault();
      setLayer((current) => current ?? "shortcuts");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setLayer]);

  const onRun = (item: PaletteItem) => {
    if (item.kind !== "action") navigate(item.href);
    else if (item.action === "shortcuts") setLayer("shortcuts");
    else act(item.action);
  };

  const context = useMemo(() => ({ openPalette: () => setLayer("palette"), platform }), [platform, setLayer]);
  return (
    <PaletteContext value={context}>
      {children}
      <CommandPalette open={layer === "palette"} onOpenChange={(open) => setLayer(open ? "palette" : null)} sources={sources} onRun={onRun} opener={openerOf} />
      <ShortcutSheet open={layer === "shortcuts"} onOpenChange={(open) => setLayer(open ? "shortcuts" : null)} platform={platform} opener={openerOf} />
    </PaletteContext>
  );
}
