import { nextSetupStep, type SetupStep, setupRemaining } from "@factory/core";
import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { SettingsSection } from "@/components/kit/settings";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { requireCan } from "../../../principal";
import { setupSteps } from "../../../setup-steps";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Setup");

export const dynamic = "force-dynamic";

function StepMark({ step, index, next }: { step: SetupStep; index: number | null; next: boolean }) {
  if (step.state === "done") {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-success/12 text-success-foreground">
        <CheckIcon aria-hidden className="size-3" />
      </span>
    );
  }
  return (
    <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] tabular-nums", next ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground", index === null && "border-dashed")}>
      {index === null ? null : index + 1}
    </span>
  );
}

/**
 * A done step links back to its page by its title. A step left carries a button that names its action, the primary one on
 * the next step, unless it waits on an earlier step. Optional steps carry no number, since they never count toward the total.
 * Below sm the action drops under the text, so the text keeps the row's width.
 */
function StepList({ steps, next, numbered }: { steps: readonly SetupStep[]; next: SetupStep | null; numbered: boolean }) {
  return (
    <ol className="divide-y overflow-hidden rounded-xl border bg-card">
      {steps.map((step, index) => {
        const isNext = step.id === next?.id;
        return (
          <li
            key={step.id}
            data-step={step.id}
            data-state={step.state}
            data-next={isNext || undefined}
            data-optional={step.optional || undefined}
            aria-current={isNext ? "step" : undefined}
            className={cn("grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[auto_minmax(0,1fr)_auto]", isNext && "bg-primary/4")}
          >
            <StepMark step={step} index={numbered ? index : null} next={isNext} />
            <div className="flex min-w-0 flex-col gap-0.5">
              {step.state === "done" && step.href ? (
                <Link href={step.href} className="-my-0.5 inline-flex min-h-6 w-fit items-center text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                  {step.title}
                </Link>
              ) : (
                <span className={cn("font-medium", step.state === "done" && "text-muted-foreground")}>{step.title}</span>
              )}
              {step.detail ? <span className="text-pretty text-muted-foreground text-xs">{step.detail}</span> : null}
            </div>
            <div className="col-start-2 flex items-center gap-2 empty:hidden sm:col-start-3 sm:justify-end">
              {step.phase ? <Badge variant={step.phase === "failed" ? "error" : "outline"}>{step.phase === "failed" ? "Failed" : "Checking"}</Badge> : null}
              {step.state === "done" ? (
                <Badge variant="success">Done</Badge>
              ) : step.href && step.action && !step.blocked ? (
                <Button variant={isNext ? "default" : "outline"} className="press shrink-0" render={<Link href={step.href} />}>
                  {step.action}
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default async function SetupPage() {
  await requireCan("change_settings");
  const steps = await setupSteps();
  const remaining = setupRemaining(steps);
  const next = nextSetupStep(steps);
  const required = steps.filter((step) => !step.optional);
  const optional = steps.filter((step) => step.optional);
  const done = required.length - remaining;
  return (
    <Page crumb="Setup" width="2xl">
      <h1 className="sr-only">Setup</h1>
      <header className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-4">
          <p className="text-pretty text-muted-foreground text-sm" data-setup-remaining={remaining}>
            {remaining === 0 ? "Every step is done. The factory is ready for work." : `${remaining} ${remaining === 1 ? "step" : "steps"} left. Next: ${next?.title ?? ""}.`}
          </p>
          <span className="shrink-0 font-semibold text-sm tabular-nums tracking-tight">
            {done} of {required.length}
          </span>
        </div>
        <div aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-muted-foreground transition-[width] duration-500 ease-(--ease-out) motion-reduce:transition-none" style={{ width: `${Math.round((done / required.length) * 100)}%` }} />
        </div>
      </header>
      <SettingsSection title="Required">
        <StepList steps={required} next={next} numbered />
      </SettingsSection>
      <SettingsSection title="Optional" description="Sources beyond GitHub. They never count toward the steps left.">
        <StepList steps={optional} next={null} numbered={false} />
      </SettingsSection>
    </Page>
  );
}
