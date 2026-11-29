import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { stepDetailsByBlock } from "./use-step-details";

describe("stepDetailsByBlock", () => {
  it("gives each steps block the next entries of the message's history", () => {
    const first: MessageBlock = {
      kind: "steps",
      steps: [
        { label: "Search", count: 1 },
        { label: "Read", count: 1 },
      ],
    };
    const text: MessageBlock = { kind: "text", text: "Found it." };
    const second: MessageBlock = { kind: "steps", steps: [{ label: "Run command", count: 1 }] };
    const a = [{ arguments: "{}" }];
    const c = [{ arguments: '{"command":"ls"}' }];

    const byBlock = stepDetailsByBlock([first, text, second], [a, null, c]);

    expect(byBlock.get(first)).toEqual([a, null]);
    expect(byBlock.get(second)).toEqual([c]);
    expect(byBlock.has(text)).toBe(false);
  });

  it("has nothing for any block while the history is not loaded", () => {
    const block: MessageBlock = { kind: "steps", steps: [{ label: "Search", count: 1 }] };
    expect(stepDetailsByBlock([block], undefined).size).toBe(0);
  });
});
