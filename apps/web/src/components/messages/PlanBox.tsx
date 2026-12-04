import { Plural, useLingui } from "@lingui/react/macro";
import type { PlanStep } from "@rakazo/contracts";
import { cn } from "@rakazo/ui-web";
import { Check, Circle, Hourglass, LoaderCircle } from "lucide-react";

/**
 * The task list a bot keeps while it works: each step with a mark for where it stands. Only the
 * step in progress reads in full text. Once the turn is over nothing spins: a step the bot left
 * in progress shows as stopped.
 */
export function PlanBox({
  steps,
  runningHelpers,
  live,
}: {
  steps: readonly PlanStep[];
  /** Subagents of this run still working, shown under the step in progress. */
  runningHelpers: number;
  /** The run is still working on this list. */
  live: boolean;
}) {
  const { t } = useLingui();
  if (steps.length === 0) return null;
  return (
    <div className="w-full rounded-xl border border-border px-4 py-3" data-testid="plan-box">
      <ol className="space-y-2">
        {steps.map((step, index) => {
          const content = step.content;
          const active = step.status === "in_progress" && live;
          // Only the mark is labelled: a label on the row would hide the step and its helper line.
          const state =
            step.status === "completed"
              ? t`Done`
              : step.status === "pending"
                ? t`Pending`
                : step.status === "blocked"
                  ? t`Blocked`
                  : live
                    ? t`In progress`
                    : t`Stopped`;
          return (
            <li
              // Steps carry no ids, and a new list replaces the old one whole.
              key={index}
              data-status={step.status}
              className="flex items-start gap-2.5 text-body"
            >
              <span role="img" aria-label={state} className="mt-0.5 flex shrink-0">
                {step.status === "completed" ? (
                  <Check aria-hidden size={16} className="text-muted-foreground" />
                ) : active ? (
                  <LoaderCircle
                    aria-hidden
                    size={16}
                    className="text-foreground motion-safe:animate-spin"
                  />
                ) : step.status === "blocked" ? (
                  <Hourglass aria-hidden size={16} className="text-muted-foreground" />
                ) : (
                  <Circle
                    aria-hidden
                    size={16}
                    strokeDasharray={step.status === "pending" ? "3 3" : undefined}
                    className="text-muted-foreground"
                  />
                )}
              </span>
              <div className="min-w-0">
                <p
                  dir="auto"
                  className={cn(
                    "wrap-anywhere",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {content}
                </p>
                {step.status === "blocked" && step.reason ? (
                  <p dir="auto" className="text-body-sm text-muted-foreground wrap-anywhere">
                    {step.reason}
                  </p>
                ) : null}
                {active && runningHelpers > 0 ? (
                  <p className="text-body-sm text-foreground">
                    <Plural
                      value={runningHelpers}
                      one="# subagent working"
                      other="# subagents working"
                    />
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
