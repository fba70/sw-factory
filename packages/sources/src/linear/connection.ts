const UNREACHED = "Linear could not be reached";

/** The failure a Linear check records when Linear never answered, with the runtime's own error in parentheses. */
export const linearUnreachedDetail = (error: string) => `${UNREACHED} (${error})`;

/** The runtime's error from a detail `linearUnreachedDetail` wrote, or null for any other failure. */
export const linearUnreachedError = (detail: string): string | null => (detail.startsWith(`${UNREACHED} (`) && detail.endsWith(")") ? detail.slice(UNREACHED.length + 2, -1) : null);
