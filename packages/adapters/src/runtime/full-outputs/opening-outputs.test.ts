import { describe, expect, it } from "vitest";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import { FullOutputs } from "./full-outputs.js";
import { keepOpeningOutputs, openingOutput, openingOutputView } from "./opening-outputs.js";

const longLog = [
  ...Array.from({ length: 800 }, (_, n) => `build step ${n} ok`),
  "##[error]src/cart.test.ts:42 expected 10.04 to equal 10.05",
].join("\n");

describe("opening outputs", () => {
  it("shows a short output whole", () => {
    const output = openingOutput({ stdout: "facts\n", stderr: "", exitCode: 0 }, []);
    const view = openingOutputView(output, { kept: true, digests: true });
    expect(view.trailer).toBeUndefined();
    expect(view.body).toBe(output.text);
    expect(view.body).toContain("facts");
  });

  it("names the id the runtime keeps a long output under, the same on every attempt", () => {
    const output = openingOutput({ stdout: longLog, stderr: "", exitCode: 1 }, []);
    expect(output.text.length).toBeGreaterThan(TOOL_RESULT_TEXT_LIMIT);
    const view = openingOutputView(output, { kept: true, digests: true });
    const store = keepOpeningOutputs(new FullOutputs(), [output])!;
    const id = /out_[A-Za-z0-9]+/.exec(view.trailer!)![0];
    expect(store.get(id)?.text).toContain("##[error]src/cart.test.ts:42");
    expect(openingOutputView(output, { kept: true, digests: true })).toEqual(view);
  });

  it("cuts a long output with no trailer when the run cannot read it back", () => {
    const output = openingOutput({ stdout: longLog, stderr: "", exitCode: 1 }, []);
    const view = openingOutputView(output, { kept: false, digests: false });
    expect(view.trailer).toBeUndefined();
    expect(view.body.length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
  });

  it("cleans the run's secrets before anything is shown or kept", () => {
    const output = openingOutput(
      { stdout: "GH_TOKEN=fake-gh-token-1234\n", stderr: "", exitCode: 0 },
      ["fake-gh-token-1234"],
    );
    expect(output.text).not.toContain("fake-gh-token-1234");
  });
});
