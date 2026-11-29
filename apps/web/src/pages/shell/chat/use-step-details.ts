import type { MessageBlock } from "@rakazo/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { StepCalls } from "../../../components/messages/ToolActivityDisclosure";
import { queryClient, useQueryUserId } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";

/**
 * The kept calls of a saved reply's steps, for the person who started its run. Anyone else is
 * refused, which leaves the rows at their label and count. Read through the chat's own space
 * client, which may not be the selected space. A saved reply's calls never change, so each
 * message is read once and not again on mount.
 */
export function useStepDetails(
  rpc: ReturnType<typeof createSpaceRpc>,
  target: { botId: string } | { groupId: string },
  messageId: string,
  enabled: boolean,
): StepCalls | undefined {
  const userId = useQueryUserId();
  const query = useQuery(
    {
      // Message ids are unique across spaces; the user keeps one person's outputs from another's.
      queryKey: [`user:${userId ?? ""}`, "threads.stepDetails", messageId],
      queryFn: () => rpc.threads.stepDetails({ ...target, messageId }),
      enabled,
      retry: false,
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnMount: false,
      // A refused read (someone else's run) stays refused; remounting must not ask again.
      retryOnMount: false,
    },
    queryClient,
  );
  const steps = query.data?.steps;
  return useMemo(() => steps?.map((step) => step?.calls ?? null), [steps]);
}

/**
 * Each steps block's share of the message's kept calls. The history numbers steps across every
 * steps block of the message in order, so each block takes the next `steps.length` entries.
 */
export function stepDetailsByBlock(
  blocks: readonly MessageBlock[],
  details: StepCalls | undefined,
): Map<MessageBlock, StepCalls> {
  const byBlock = new Map<MessageBlock, StepCalls>();
  if (!details) return byBlock;
  let next = 0;
  for (const block of blocks) {
    if (block.kind !== "steps") continue;
    byBlock.set(block, details.slice(next, next + block.steps.length));
    next += block.steps.length;
  }
  return byBlock;
}
