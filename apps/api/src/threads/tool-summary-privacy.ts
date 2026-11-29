import type { MessageBlock } from "@rakazo/contracts";

// A tool call's input (a command, a URL, a file path) can say more about the person who asked
// than the step name does, so in a shared Space only the person who started the run sees it.

export function withoutForeignToolSummary<
  E extends { type: string; payload: Record<string, unknown> },
>(event: E, viewerStartedRun: boolean): E {
  if (viewerStartedRun || event.type !== "agent.tool.called" || !("summary" in event.payload))
    return event;
  const { summary: _summary, ...payload } = event.payload;
  return { ...event, payload };
}

export function withoutForeignToolInputs<
  M extends { runId?: string | null; blocks: readonly MessageBlock[] },
>(messages: M[], viewerStartedRun: (runId: string) => boolean): M[] {
  return messages.map((message) =>
    message.runId && viewerStartedRun(message.runId)
      ? message
      : { ...message, blocks: message.blocks.map(withoutToolInputs) },
  );
}

function withoutToolInputs(block: MessageBlock): MessageBlock {
  if (block.kind === "steps") {
    return { ...block, steps: block.steps.map(({ inputs: _inputs, ...step }) => step) };
  }
  if (block.kind === "progress") {
    const { pendingToolInputs: _pendingToolInputs, ...rest } = block;
    return rest;
  }
  return block;
}
