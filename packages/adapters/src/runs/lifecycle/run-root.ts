import type { Prisma } from "@rakazo/db";

/** The root a run started by this one's work inherits (see Run.rootMessageId). */
export async function inheritedRoot(
  tx: Pick<Prisma.TransactionClient, "run">,
  run: { id: string; rootMessageId?: string | null },
): Promise<string | null> {
  if (run.rootMessageId !== undefined) return run.rootMessageId;
  const row = await tx.run.findUnique({ where: { id: run.id }, select: { rootMessageId: true } });
  return row?.rootMessageId ?? null;
}
