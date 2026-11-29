import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
}));

import { ToolCallDetails } from "./ToolCallDetails";

describe("ToolCallDetails", () => {
  it("shows the input and the output in monospace", () => {
    const html = renderToStaticMarkup(
      <ToolCallDetails call={{ arguments: '{"command":"ls"}', result: "a.txt\nb.txt" }} />,
    );
    expect(html).toContain("font-mono");
    expect(html).toContain("&quot;command&quot;: &quot;ls&quot;");
    expect(html).toContain("a.txt\nb.txt");
  });

  it("labels a failed call's output as the error", () => {
    const html = renderToStaticMarkup(
      <ToolCallDetails call={{ arguments: "{}", result: "not found", failed: true }} />,
    );
    expect(html).toContain("Error");
  });

  it("shows arguments that are not JSON as they came", () => {
    const html = renderToStaticMarkup(<ToolCallDetails call={{ arguments: "not json" }} />);
    expect(html).toContain("not json");
  });

  it("says so when a call kept no text", () => {
    const html = renderToStaticMarkup(<ToolCallDetails call={{ image: { artifactId: "a" } }} />);
    expect(html).toContain("Details were not kept");
  });
});
