import { Plural, Trans } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { ThreadMessage, ToolStepCall } from "@rakazo/contracts";
import { formatCompactDuration, toolCallSummary } from "@rakazo/core";
import { Badge } from "@rakazo/ui-web/components/ui/badge";
import { Button } from "@rakazo/ui-web/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@rakazo/ui-web/components/ui/collapsible";
import { ChevronRight, X } from "lucide-react";
import type { ReactNode } from "react";
import { Fragment, useState } from "react";
import { toolStepCount } from "../../lib/chat/tool-activity-view";
import { ToolCallDetails } from "./ToolCallDetails";

type ToolStep = Extract<ThreadMessage["blocks"][number], { kind: "steps" }>["steps"][number];
type MessageBlock = ThreadMessage["blocks"][number];

/** The kept calls of each step, by the step's position; null where they were not kept. */
export type StepCalls = readonly (readonly ToolStepCall[] | null)[];

type RowState = "running" | "failed" | "done";

function callSummary(call: ToolStepCall): string {
  if (!call.arguments) return "";
  try {
    return toolCallSummary(JSON.parse(call.arguments));
  } catch {
    return call.arguments;
  }
}

function StepMark({ state }: { state: RowState }) {
  if (state === "failed") {
    return <X aria-hidden size={12} strokeWidth={2.2} className="shrink-0 text-destructive" />;
  }
  return (
    <span
      className={`text-label ${
        state === "running"
          ? "text-warning motion-safe:animate-[rkPulse_1.2s_ease-in-out_infinite]"
          : "text-success"
      }`}
    >
      {state === "running" ? "◷" : "✓"}
    </span>
  );
}

function RowText({
  state,
  label,
  count,
  summary,
}: {
  state: RowState;
  label: string;
  /** Shown after the label when one row stands for several calls. */
  count?: number;
  summary?: string;
}) {
  return (
    <>
      <StepMark state={state} />
      <span
        className={`min-w-0 truncate text-body-sm ${summary ? "max-w-1/2 shrink-0" : "flex-1"} ${
          state === "running" ? "text-foreground" : "text-muted-foreground"
        }`}
        title={label}
      >
        {label}
        {count && count > 1 ? ` ×${count}` : ""}
      </span>
      {summary ? (
        <span
          className="min-w-0 flex-1 truncate text-start font-mono text-body-sm text-foreground/75"
          dir="ltr"
          title={summary}
        >
          {summary}
        </span>
      ) : null}
      {state === "failed" ? (
        <Badge variant="destructive" className="shrink-0">
          <Trans>failed</Trans>
        </Badge>
      ) : null}
    </>
  );
}

/** A finished call: opens under itself to what it was sent and what came back. */
function ToolCallRow({
  label,
  call,
  failed,
}: {
  label: string;
  call: ToolStepCall;
  failed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const summary = callSummary(call);
  return (
    <div data-testid="tool-call-row">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="w-full min-w-0 justify-start gap-2 px-1 font-normal"
      >
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className={`shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none rtl:rotate-180 ${
            open ? "rotate-90 rtl:rotate-90" : ""
          }`}
        />
        <RowText state={failed ? "failed" : "done"} label={label} summary={summary} />
      </Button>
      {open ? (
        <div className="ps-6">
          <ToolCallDetails call={call} />
        </div>
      ) : null}
    </div>
  );
}

function PlainRow({
  state,
  label,
  count,
  summary,
}: {
  state: RowState;
  label: string;
  count?: number;
  summary?: string;
}) {
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2 px-1">
      <RowText state={state} label={label} count={count} summary={summary} />
    </div>
  );
}

export function ToolSteps({
  steps,
  currentIndex,
  details,
}: {
  steps: readonly ToolStep[];
  currentIndex?: number;
  /** Kept calls aligned with `steps`, for the run's owner once the reply is saved. */
  details?: StepCalls;
}) {
  return (
    <div className="space-y-0.5" data-testid="tool-rows">
      {steps.map((step, index) => {
        const isCurrent = index === currentIndex;
        const calls = details?.[index];
        // A step's outcomes only say which call failed when it has one call.
        const onlyCallFailed = step.count === 1 && Boolean(step.outcomes?.failed);
        return (
          <Fragment key={index}>
            {step.note ? (
              <div className="py-1 text-body-sm text-foreground/75" data-testid="tool-step-note">
                <ChatMarkdown>{step.note}</ChatMarkdown>
              </div>
            ) : null}
            {calls?.length ? (
              calls.map((call, callIndex) => (
                <ToolCallRow
                  key={callIndex}
                  label={step.label}
                  call={call}
                  failed={Boolean(call.failed) || onlyCallFailed}
                />
              ))
            ) : step.inputs?.length ? (
              // Live rows: nothing has come back yet, so there is nothing to open.
              step.inputs.map((input, inputIndex) => (
                <PlainRow
                  key={inputIndex}
                  label={step.label}
                  summary={input}
                  state={
                    isCurrent && inputIndex === (step.inputs?.length ?? 0) - 1
                      ? "running"
                      : onlyCallFailed
                        ? "failed"
                        : "done"
                  }
                />
              ))
            ) : (
              <PlainRow
                label={step.label}
                count={step.count}
                state={isCurrent ? "running" : onlyCallFailed ? "failed" : "done"}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * The tool-activity card. It starts open and stays open when the run ends, so the calls
 * stay readable after the turn; a manual toggle holds across updates.
 */
export function ToolActivityDisclosure({
  live,
  stepCount,
  durationMs,
  children,
}: {
  live: boolean;
  stepCount: number;
  durationMs?: number;
  children: ReactNode;
}) {
  const duration = formatCompactDuration(durationMs);
  const toolCount = stepCount;
  return (
    <Collapsible
      defaultOpen
      data-testid="tool-activity"
      data-live={live || undefined}
      className="group"
    >
      <CollapsibleTrigger
        className={`flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-md py-0.5 pe-1.5 text-body-sm font-medium outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
          live ? "text-foreground/75" : "text-muted-foreground"
        }`}
      >
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className="transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
        <span className="flex items-center gap-2">
          <span>{live ? <Trans>Working…</Trans> : <Trans>Done</Trans>}</span>
          <span>
            <Plural value={toolCount} one="# tool" other="# tools" />
          </span>
          {!live && duration ? <span>{duration}</span> : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound>
        <div className="ms-[7px] mt-0.5 border-s border-border ps-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A tools-only message: a plain muted line between messages, not a chat bubble.
 */
export function StandaloneToolActivity({
  live,
  steps,
  stepCount,
  durationMs,
  details,
}: {
  live: boolean;
  steps: readonly ToolStep[];
  stepCount: number;
  durationMs?: number;
  details?: StepCalls;
}) {
  return (
    <div className="flex justify-start" dir="ltr" data-testid="tool-activity-line">
      <div className="max-w-full min-w-0 ps-1">
        <ToolActivityDisclosure live={live} stepCount={stepCount} durationMs={durationMs}>
          <ToolSteps
            steps={steps}
            currentIndex={live ? steps.length - 1 : undefined}
            details={details}
          />
        </ToolActivityDisclosure>
      </div>
    </div>
  );
}

/** A bot message whose only visible blocks are tool cards: one slim line per card, no bubble. */
export function ToolOnlyNarration({
  blocks,
  live,
  detailsFor,
}: {
  blocks: readonly MessageBlock[];
  live: boolean;
  /** The kept calls of one steps block's steps. */
  detailsFor?: (block: MessageBlock) => StepCalls | undefined;
}) {
  return (
    <>
      {blocks.map((block, i) =>
        block.kind === "steps" ? (
          <StandaloneToolActivity
            key={i}
            live={live}
            steps={block.steps}
            stepCount={toolStepCount(block.steps)}
            durationMs={block.durationMs}
            details={detailsFor?.(block)}
          />
        ) : null,
      )}
    </>
  );
}
