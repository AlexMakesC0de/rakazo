import { describe, expect, it, vi } from "vitest";
import { inheritedRoot } from "./run-root.js";

describe("inheritedRoot", () => {
  it("uses the root the sender's run already carries", async () => {
    const findUnique = vi.fn();
    expect(
      await inheritedRoot({ run: { findUnique } } as never, { id: "r1", rootMessageId: "m1" }),
    ).toBe("m1");
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("reads it when the caller passed a run without it", async () => {
    const findUnique = vi.fn().mockResolvedValue({ rootMessageId: "m2" });
    expect(await inheritedRoot({ run: { findUnique } } as never, { id: "r1" })).toBe("m2");
  });

  it("keeps a run with no root rootless", async () => {
    const findUnique = vi.fn().mockResolvedValue({ rootMessageId: null });
    expect(await inheritedRoot({ run: { findUnique } } as never, { id: "r1" })).toBeNull();
  });
});
