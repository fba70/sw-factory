import { type ReactNode, useId } from "react";
import { PageHeading } from "@/components/shell/page";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const present = (node: ReactNode) => node !== undefined && node !== null && node !== false;

/** A settings page's h1 and the line under it. The band carries the Settings crumb, so this is the page's `PageHeading`. */
export function SettingsHeader({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return <PageHeading lede={present(description) ? description : undefined}>{title}</PageHeading>;
}

export function SettingsSection({ title, description, action, children, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-medium text-sm">{title}</h2>
          {present(description) && <p className="mt-0.5 text-pretty text-muted-foreground text-sm">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function SettingsRows({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("divide-y overflow-hidden rounded-xl border bg-card", className)}>{children}</div>;
}

/** The id of the help text in the row whose `htmlFor` is `controlId`. Set it as the control's `aria-describedby`. */
export const settingsHelpId = (controlId: string) => `${controlId}-help`;

/** One setting: label and help on the left, the control on the right. Pass `htmlFor` when the control is a single labelable element, and describe it with `settingsHelpId(htmlFor)`; otherwise the controls are grouped under the label and described by the help. */
export function SettingsRow({ label, help, htmlFor, children, wide = false }: { label: ReactNode; help?: ReactNode; htmlFor?: string; children?: ReactNode; wide?: boolean }) {
  const labelId = useId();
  const groupHelpId = useId();
  const helpId = htmlFor === undefined ? groupHelpId : settingsHelpId(htmlFor);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3.5">
      <div className="min-w-0 flex-1 basis-44">
        {htmlFor === undefined ? (
          <p id={labelId} className="font-medium text-sm">
            {label}
          </p>
        ) : (
          <Label htmlFor={htmlFor}>{label}</Label>
        )}
        {present(help) && (
          <div id={helpId} className="mt-0.5 text-pretty text-muted-foreground text-xs">
            {help}
          </div>
        )}
      </div>
      {present(children) && (
        <div
          role={htmlFor === undefined ? "group" : undefined}
          aria-labelledby={htmlFor === undefined ? labelId : undefined}
          aria-describedby={htmlFor === undefined && present(help) ? helpId : undefined}
          className={cn("flex shrink-0 items-center gap-2", wide && "w-full sm:w-64")}
        >
          {children}
        </div>
      )}
    </div>
  );
}
