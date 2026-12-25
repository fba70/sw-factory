"use client";

import { useSyncExternalStore } from "react";
import { GooOrb } from "./goo-orb";
import { type DayPart, dayPartAt } from "./home-model";

const noSubscribe = () => () => {};

const HELLO: Record<DayPart, string> = { night: "Hello", morning: "Good morning", afternoon: "Good afternoon", evening: "Good evening" };

/**
 * The server cannot know the owner's clock, so it says Hello and the browser swaps in the part of the day. The fade-in
 * is CSS, so the greeting shows before hydration and with scripts off.
 */
export function Greeting({ email, busy = false }: { email: string; busy?: boolean }) {
  const hello = useSyncExternalStore(noSubscribe, () => HELLO[dayPartAt(new Date().getHours())], () => "Hello");
  return (
    <div className="mb-8 flex animate-in flex-col items-center gap-5 text-center duration-400 ease-out fade-in slide-in-from-bottom-2 motion-reduce:animate-none">
      <GooOrb size={48} busy={busy} />
      <h2 className="text-balance font-medium text-2xl tracking-tight md:text-[1.875rem] md:leading-tight">
        {hello}, {email.split("@")[0]}
      </h2>
    </div>
  );
}
