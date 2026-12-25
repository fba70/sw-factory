export const stepDeadline = (now: number, withinMs: number | null, runDeadline: number): number => (withinMs === null ? runDeadline : Math.min(now + withinMs, runDeadline));
