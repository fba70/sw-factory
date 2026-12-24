import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ConnectionTone = "on" | "partial" | "off" | "failed";

const DOT: Record<ConnectionTone, string> = { on: "bg-success", partial: "bg-warning", off: "bg-muted-foreground/40", failed: "bg-destructive" };

/**
 * The square mark at the start of a connection: the service's initial, or a short mark of up to two letters. It is solid
 * only while connected, so the fill always means one thing, unless `dim` says otherwise. A dimmed mark keeps legible
 * letters on a muted fill rather than fading.
 */
export function ConnectionMark({ label, icon, tone, dim = tone !== "on", className }: { label: string; icon?: ReactNode; tone: ConnectionTone; dim?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-xl font-semibold text-sm shadow-xs/5 transition-colors duration-300",
        dim ? "bg-muted text-muted-foreground" : "bg-foreground text-background",
        className,
      )}
    >
      {icon ?? (label.length === 2 ? label : label.slice(0, 1).toUpperCase())}
    </span>
  );
}

/** Mark, name, a dot with one status line, and the controls on the right. Used as a card header or as a row. */
/** `mark` names the initial when `label` is not plain text. */
/** `heading` is h3 under a section heading, h2 for a card that sits right under the page title. `dim` overrides when the mark dims, as a repository's does only while it is disabled. */
export function ConnectionHeader({
  id,
  label,
  mark,
  icon,
  tone,
  dim,
  status,
  children,
  className,
  heading: Heading = "h3",
}: {
  id?: string;
  label: ReactNode;
  mark?: string;
  /** Drawn in place of the letters, such as a provider's logo. */
  icon?: ReactNode;
  tone: ConnectionTone;
  dim?: boolean;
  status: ReactNode;
  children?: ReactNode;
  className?: string;
  heading?: "h2" | "h3";
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 p-4", className)}>
      <ConnectionMark label={mark ?? (typeof label === "string" ? label : "?")} icon={icon} tone={tone} {...(dim === undefined ? {} : { dim })} />
      <div className="min-w-0 flex-1 basis-40">
        <Heading className="truncate font-medium text-sm" id={id}>
          {label}
        </Heading>
        <p className="flex items-start gap-1.5 text-muted-foreground text-xs">
          <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full transition-colors", DOT[tone])} />
          <span className="line-clamp-2 text-pretty">{status}</span>
        </p>
      </div>
      {children ? <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">{children}</div> : null}
    </div>
  );
}

/** A connection card: header, an optional body of fields, and a muted footer line with its trailing control. */
export function ConnectionCard({ header, children, footer, footerAction, className, ...rest }: { header: ReactNode; footer?: ReactNode; footerAction?: ReactNode } & ComponentProps<"section">) {
  return (
    <section className={cn("relative w-full overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs/5", className)} {...rest}>
      {header}
      {children ? <div className="flex flex-col gap-5 border-t p-4">{children}</div> : null}
      {footer || footerAction ? (
        <footer className="flex min-h-14 items-center gap-3 border-t bg-muted/40 px-4 py-2">
          <p className="min-w-0 flex-1 text-pretty text-muted-foreground text-xs">{footer}</p>
          {footerAction}
        </footer>
      ) : null}
    </section>
  );
}
