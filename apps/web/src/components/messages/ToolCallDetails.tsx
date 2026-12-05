import { Trans } from "@lingui/react/macro";
import type { ToolStepCall } from "@rakazo/contracts";
import { Badge } from "@rakazo/ui-web/components/ui/badge";

const BLOCK =
  "rk-scroll max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-border bg-muted px-3 py-2 text-start font-mono text-body-sm leading-[1.6] text-foreground";

function prettyArguments(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** What one tool call was sent and what came back, as it was kept with the reply. */
export function ToolCallDetails({ call }: { call: ToolStepCall }) {
  // A call that returned only a picture keeps no text to show.
  if (!call.arguments && !call.result) {
    return (
      <p className="py-1 text-body-sm text-muted-foreground">
        <Trans>Details were not kept</Trans>
      </p>
    );
  }
  return (
    <div className="space-y-1.5 py-1" dir="ltr" data-testid="tool-call-details">
      {call.arguments ? <pre className={BLOCK}>{prettyArguments(call.arguments)}</pre> : null}
      {call.result ? (
        <div className="space-y-1">
          {call.failed ? (
            <Badge variant="destructive">
              <Trans>Error</Trans>
            </Badge>
          ) : null}
          <pre className={BLOCK}>{call.result}</pre>
        </div>
      ) : null}
    </div>
  );
}
