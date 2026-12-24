/**
 * The one look of a selected navigation item, in the sidebar, the settings rail and the settings pills: an accent
 * fill, and on a vertical list the blue bar. In-page toggles (List/Board, the Spend period) keep the segmented style.
 */
export const navItemTone = (on: boolean) => (on ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground");

/** The blue bar on a vertical list's selected item. Its parent is `relative`. */
export const NAV_MARK = "absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary";
